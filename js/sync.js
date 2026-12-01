/* Cross-device sync through free public MQTT brokers (no account, no daily message cap).
   Each "room" is a random, unguessable code. Every device derives an Ed25519 key pair from it;
   updates go to one topic named after the public key, signed with the secret key, as
   "<updated>.<save code>.<signature>". Editors (who know the room) and read-only viewers (who only
   know the public key, from a &watch= link) subscribe to that topic and keep whichever correctly
   signed version is newest. Anyone can see topics on a public broker, but without the room
   nobody can post an update the tracker will accept.
   Messages are retained, so a device that connects gets the latest one straight away, and each
   device also keeps its own copy. Two brokers are used at once, so one being down doesn't matter.
   (Sync used ntfy.sh until December 2026; its free daily message cap ran out during long runs.) */
(function () {
  'use strict';
  const DG = window.DG;
  const BROKERS = window.DG_BROKERS || ['wss://broker.hivemq.com:8884/mqtt', 'wss://broker.emqx.io:8084/mqtt'];
  const ROOM_KEY = 'deadgod-tracker:room';

  const validRoom = (r) => typeof r === 'string' && /^[a-z0-9]{12,40}$/.test(r);
  function getRoom() { try { const r = localStorage.getItem(ROOM_KEY); return validRoom(r) ? r : null; } catch (_) { return null; } }
  function setRoom(r) { try { if (r) localStorage.setItem(ROOM_KEY, r); else localStorage.removeItem(ROOM_KEY); } catch (_) { /* ignore */ } }
  function newRoom() {
    const b = new Uint8Array(12); crypto.getRandomValues(b);
    return Array.from(b, (x) => x.toString(36).padStart(2, '0')).join('').slice(0, 20);
  }

  const nacl = window.nacl;
  const te = new TextEncoder(), td = new TextDecoder();
  const b64u = (bytes) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const unb64u = (s) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
  const hex = (bytes) => Array.from(bytes, (x) => x.toString(16).padStart(2, '0')).join('');
  const keyCache = new Map();
  function roomKeys(room) {
    if (!keyCache.has(room)) keyCache.set(room, nacl.sign.keyPair.fromSeed(nacl.hash(te.encode('deadgod-tracker viewer key v1:' + room)).slice(0, 32)));
    return keyCache.get(room);
  }
  const validWatch = (w) => typeof w === 'string' && /^[A-Za-z0-9_-]{43}$/.test(w);
  function watchKey(room) { return b64u(roomKeys(room).publicKey); }
  const feedTopic = (watch) => 'deadgod-tracker/v2/' + hex(nacl.hash(unb64u(watch))).slice(0, 32);

  // ---- minimal MQTT 3.1.1 client over WebSocket (QoS 0 only) ----
  const str = (s) => { const b = te.encode(s); return [b.length >> 8, b.length & 255, ...b]; };
  function packet(type, body) {
    const len = []; let n = body.length;
    do { let d = n % 128; n = Math.floor(n / 128); if (n) d |= 128; len.push(d); } while (n);
    const out = new Uint8Array(1 + len.length + body.length);
    out[0] = type; out.set(len, 1); out.set(body, 1 + len.length);
    return out;
  }
  // One broker connection that stays up: reconnects with backoff, pings every 30 s and
  // reconnects when the broker goes quiet (some embedded browsers drop sockets silently).
  function brokerLink(url, { topic, onPayload, onChange }) {
    let ws = null, closed = false, up = false, buf = new Uint8Array(0), lastIn = 0, tries = 0, retry = null, pid = 1;
    let pending = null; // newest payload waiting to be published
    const send = (p) => { try { ws.send(p); } catch (_) { /* reconnect will follow */ } };
    function setUp(v) { if (up !== v) { up = v; onChange(); } }
    function open() {
      if (closed) return;
      try { ws = new WebSocket(url, 'mqtt'); } catch (_) { return later(); }
      ws.binaryType = 'arraybuffer';
      ws.onopen = () => {
        lastIn = Date.now();
        const id = 'dgt' + Math.random().toString(36).slice(2, 14);
        send(packet(0x10, [...str('MQTT'), 4, 0x02, 0, 60, ...str(id)]));
      };
      ws.onmessage = (e) => { lastIn = Date.now(); feed(new Uint8Array(e.data)); };
      ws.onclose = () => { setUp(false); later(); };
      ws.onerror = () => { try { ws.close(); } catch (_) { /* ignore */ } };
    }
    function later() {
      if (closed) return;
      clearTimeout(retry);
      retry = setTimeout(open, Math.min(60000, 1000 * 2 ** tries++));
    }
    function feed(chunk) {
      const all = new Uint8Array(buf.length + chunk.length); all.set(buf); all.set(chunk, buf.length);
      let o = 0;
      while (all.length - o >= 2) {
        let len = 0, mul = 1, i = o + 1, b;
        do { if (i >= all.length) { buf = all.slice(o); return; } b = all[i++]; len += (b & 127) * mul; mul *= 128; } while (b & 128);
        if (all.length - i < len) break;
        handle(all[o] >> 4, all[o] & 15, all.subarray(i, i + len));
        o = i + len;
      }
      buf = all.slice(o);
    }
    function handle(type, flags, body) {
      if (type === 2) { // CONNACK
        if (body[1] !== 0) { try { ws.close(); } catch (_) { /* ignore */ } return; }
        tries = 0; setUp(true);
        const id = pid++ & 0xffff || 1;
        send(packet(0x82, [id >> 8, id & 255, ...str(topic), 0]));
        if (pending) { send(pending); pending = null; }
      } else if (type === 3) { // PUBLISH
        const tl = (body[0] << 8) | body[1];
        let o = 2 + tl; if ((flags >> 1) & 3) o += 2;
        onPayload(td.decode(body.subarray(o)));
      }
    }
    open();
    const ping = setInterval(() => {
      if (closed || !ws) return;
      if (ws.readyState === 1 && Date.now() - lastIn > 75000) { try { ws.close(); } catch (_) { /* ignore */ } return; }
      if (ws.readyState === 1) send(new Uint8Array([0xc0, 0]));
    }, 30000);
    return {
      get up() { return up; },
      publish(text) { // retained, so a device that connects later gets it at once
        const p = packet(0x31, [...str(topic), ...te.encode(text)]);
        if (up) { send(p); pending = null; } else pending = p; // sent once connected
      },
      wake() { if (!closed && (!ws || ws.readyState > 1)) { clearTimeout(retry); tries = 0; open(); } },
      close() { closed = true; clearTimeout(retry); clearInterval(ping); if (ws) try { ws.close(); } catch (_) { /* ignore */ } },
    };
  }

  // Follows the signed topic for a public key on every broker; onState gets each newer, correctly signed state.
  function channel(key, { onState, onStatus = () => {} }) {
    const pub = unb64u(key), topic = feedTopic(key);
    let newest = 0;
    const onPayload = (msg) => {
      const j = msg.lastIndexOf('.');
      if (j < 1) return;
      const body = msg.slice(0, j);
      let ok = false;
      try { ok = nacl.sign.detached.verify(te.encode(body), unb64u(msg.slice(j + 1)), pub); } catch (_) { ok = false; }
      if (!ok) return;
      const s = parse(body);
      if (s && s.updated > newest) { newest = s.updated; onState(s); }
    };
    const status = () => onStatus(links.some((l) => l.up) ? 'live' : navigator.onLine === false ? 'offline' : 'connecting');
    const links = BROKERS.map((url) => brokerLink(url, { topic, onPayload, onChange: status }));
    status();
    const wake = () => { if (!document.hidden) links.forEach((l) => l.wake()); };
    document.addEventListener('visibilitychange', wake);
    window.addEventListener('online', wake);
    return {
      get newest() { return newest; },
      seen(updated) { newest = Math.max(newest, updated); },
      publish(text) { links.forEach((l) => l.publish(text)); },
      close() { links.forEach((l) => l.close()); document.removeEventListener('visibilitychange', wake); window.removeEventListener('online', wake); },
    };
  }

  function parse(msg) {
    const i = msg.indexOf('.');
    if (i < 1) return null;
    const updated = +msg.slice(0, i);
    try { const s = DG.decode(msg.slice(i + 1)); s.updated = updated; return s; } catch (_) { return null; }
  }
  function signed(room, state) {
    const body = state.updated + '.' + DG.encode(state);
    return body + '.' + b64u(nacl.sign.detached(te.encode(body), roomKeys(room).secretKey));
  }

  // Read-only viewer: follows the feed for a public key. onRemote(state) gets each newer state.
  function watch(key, { onRemote, onStatus = () => {} }) {
    return channel(key, { onState: onRemote, onStatus });
  }

  // Editor: connects to a room. onRemote(state) runs for every newer state from another device.
  // onStatus('connecting' | 'live' | 'offline') reports the connection.
  function connect(room, { onRemote, onStatus = () => {}, getLocal }) {
    let pending = null;
    const ch = channel(watchKey(room), {
      onStatus,
      onState(s) {
        const local = getLocal ? getLocal() : null;
        if (!local || s.updated > local.updated) onRemote(s);
      },
    });
    return {
      // Publishes soon (batched), so a burst of ticks becomes one message.
      publish(state, delay = 1200) {
        clearTimeout(pending);
        pending = setTimeout(() => {
          if (state.updated <= ch.newest) return;
          ch.seen(state.updated);
          ch.publish(signed(room, state));
        }, delay);
      },
      // Shares local progress if the room has nothing newer (e.g. after a broker forgot it).
      seedIfNewer(state) {
        if (state.updated > 0 && state.updated >= ch.newest) { ch.seen(state.updated); ch.publish(signed(room, state)); }
      },
      close() { clearTimeout(pending); ch.close(); },
    };
  }

  DG.sync = { getRoom, setRoom, newRoom, validRoom, connect, watch, watchKey, validWatch };
})();
