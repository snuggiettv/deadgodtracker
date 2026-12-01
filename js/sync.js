/* Cross-device sync through ntfy.sh, a free public pub/sub relay that needs no account.
   Each "room" is a random, unguessable topic. Every save publishes the compact save code;
   every device and overlay in the room subscribes and keeps whichever version is newest.
   ntfy.sh keeps the last message for about 12 hours, and each device also keeps its own copy. */
(function () {
  'use strict';
  const DG = window.DG;
  const RELAY = 'https://ntfy.sh/';
  const ROOM_KEY = 'deadgod-tracker:room';

  const validRoom = (r) => typeof r === 'string' && /^[a-z0-9]{12,40}$/.test(r);
  function getRoom() { try { const r = localStorage.getItem(ROOM_KEY); return validRoom(r) ? r : null; } catch (_) { return null; } }
  function setRoom(r) { try { if (r) localStorage.setItem(ROOM_KEY, r); else localStorage.removeItem(ROOM_KEY); } catch (_) { /* ignore */ } }
  function newRoom() {
    const b = new Uint8Array(12); crypto.getRandomValues(b);
    return Array.from(b, (x) => x.toString(36).padStart(2, '0')).join('').slice(0, 20);
  }
  const topic = (room) => 'deadgod-' + room;

  // ---- read-only viewer feed ----
  // Editors also post every update to a second topic, signed with an Ed25519 key derived from the room.
  // A viewer link carries only the public key: it finds the feed topic from it and accepts only messages
  // signed by an editor. It can't recover the room, so it can't edit, and anything else posted there is ignored.
  const nacl = window.nacl;
  const te = new TextEncoder();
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
  const feedTopic = (watch) => 'deadgod-v-' + hex(nacl.hash(unb64u(watch))).slice(0, 32);
  const postFeed = poster();
  function publishFeed(room, state) {
    postFeed(RELAY + feedTopic(watchKey(room)), () => {
      const body = state.updated + '.' + DG.encode(state);
      return body + '.' + b64u(nacl.sign.detached(te.encode(body), roomKeys(room).secretKey));
    });
  }
  // Keeps a live subscription to an ntfy topic and hands each message text to onText.
  // EventSource alone isn't enough for a browser source left running for hours: after an error
  // response it closes for good, and some embedded browsers let it go quiet without an error.
  // So this reopens a closed or silent stream (ntfy sends a keepalive about every 45 s) and also
  // polls for the latest message every 2 minutes and whenever the page comes back, so a missed
  // update (like the timer resuming) is still picked up. (Every request counts toward ntfy's
  // per-IP rate limit, shared by all devices on the same network, so polling stays light.)
  function subscribe(top, { onText, onStatus = () => {} }) {
    let es = null, closed = false, lastSeen = 0, checks = 0;
    const seen = () => { lastSeen = Date.now(); };
    function handle(raw) {
      let data; try { data = JSON.parse(raw); } catch (_) { return; }
      if (data && data.event === 'message' && data.message) onText(data.message);
    }
    function open() {
      if (closed) return;
      if (es) es.close();
      onStatus('connecting');
      seen();
      es = new EventSource(RELAY + top + '/sse?since=latest');
      es.onopen = () => { seen(); onStatus('live'); };
      es.onmessage = (e) => { seen(); handle(e.data); };
      es.addEventListener('keepalive', seen);
      es.addEventListener('open', seen);
      es.onerror = () => onStatus(navigator.onLine === false ? 'offline' : 'connecting');
    }
    function poll() {
      if (closed) return;
      fetch(RELAY + top + '/json?poll=1&since=latest', { cache: 'no-store' })
        .then((r) => (r.ok ? r.text() : ''))
        .then((t) => t.split('\n').forEach((line) => line.trim() && handle(line)))
        .catch(() => {});
    }
    function check() {
      if (closed) return;
      if (!es || es.readyState === 2 || Date.now() - lastSeen > 100000) { open(); poll(); return; }
      if (++checks % 4 === 0) poll();
    }
    function wakeCheck() { if (closed) return; if (!es || es.readyState === 2 || Date.now() - lastSeen > 100000) open(); poll(); }
    open();
    const timer = setInterval(check, 30000);
    const wake = () => { if (!document.hidden) wakeCheck(); };
    window.addEventListener('online', wakeCheck);
    document.addEventListener('visibilitychange', wake);
    return {
      close() {
        closed = true; clearInterval(timer); if (es) es.close();
        window.removeEventListener('online', wakeCheck); document.removeEventListener('visibilitychange', wake);
      },
    };
  }

  // Posts a message, retrying a failed post (rate limit, network blip) until it lands or a newer one replaces it.
  // A retry sends whatever the newest body is by then, and waits as long as the relay asks (Retry-After).
  function poster() {
    let retry = null;
    return function post(url, makeBody, onResult = () => {}, tries = 0) {
      clearTimeout(retry);
      let wait = 0, code = 0;
      return fetch(url, { method: 'POST', body: makeBody() })
        .then((r) => {
          if (r.ok) { onResult(true); return; }
          code = r.status;
          wait = (+r.headers.get('Retry-After') || 0) * 1000;
          throw new Error('HTTP ' + r.status);
        })
        .catch(() => {
          onResult(false, code);
          if (tries < 10) retry = setTimeout(() => post(url, makeBody, onResult, tries + 1), Math.min(120000, Math.max(wait, 5000 * 2 ** tries)));
        });
    };
  }

  // Follows a viewer feed. onRemote(state) gets each newer, correctly signed state.
  function watch(key, { onRemote, onStatus = () => {} }) {
    const pub = unb64u(key);
    let newest = 0;
    return subscribe(feedTopic(key), {
      onStatus,
      onText(msg) {
        const j = msg.lastIndexOf('.');
        if (j < 1) return;
        const body = msg.slice(0, j);
        let ok = false;
        try { ok = nacl.sign.detached.verify(te.encode(body), unb64u(msg.slice(j + 1)), pub); } catch (_) { ok = false; }
        if (!ok) return;
        const s = parse(body);
        if (s && s.updated > newest) { newest = s.updated; onRemote(s); }
      },
    });
  }

  function parse(msg) {
    const i = msg.indexOf('.');
    if (i < 1) return null;
    const updated = +msg.slice(0, i);
    try { const s = DG.decode(msg.slice(i + 1)); s.updated = updated; return s; } catch (_) { return null; }
  }

  // Connects to a room. onRemote(state) runs for every newer state from another device.
  // onStatus('connecting' | 'live' | 'offline') reports the connection.
  // feed: also mirror each update to the signed read-only viewer feed (editors only).
  function connect(room, { onRemote, onStatus = () => {}, getLocal, feed = false }) {
    let remoteUpdated = 0, pending = null;
    const post = poster();
    const sub = subscribe(topic(room), {
      onStatus,
      onText(msg) {
        const s = parse(msg);
        if (!s) return;
        remoteUpdated = Math.max(remoteUpdated, s.updated);
        const local = getLocal ? getLocal() : null;
        if (!local || s.updated > local.updated) onRemote(s);
      },
    });

    return {
      // Publishes soon (batched), so a burst of ticks becomes one message.
      publish(state, delay = 1200) {
        clearTimeout(pending);
        pending = setTimeout(() => {
          if (state.updated <= remoteUpdated) return;
          remoteUpdated = state.updated;
          post(RELAY + topic(room), () => state.updated + '.' + DG.encode(state), (ok, code) => onStatus(ok ? 'live' : code ? 'error ' + code : 'offline'));
          if (feed) publishFeed(room, state);
        }, delay);
      },
      // Shares local progress if the room has nothing newer (e.g. after the relay forgot it).
      seedIfNewer(state) {
        if (state.updated > remoteUpdated && state.updated > 0) this.publish(state, 0);
        else if (feed && state.updated > 0) publishFeed(room, state); // make sure viewers have the latest after the relay forgets
      },
      close() { clearTimeout(pending); sub.close(); },
    };
  }

  DG.sync = { getRoom, setRoom, newRoom, validRoom, connect, watch, watchKey, validWatch };
})();
