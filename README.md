# Dead God Tracker (manual, console-friendly)

A static web checklist for a Dead God run in *The Binding of Isaac: Repentance / Repentance+*,
made for console players who can't read a save file. Tick things off in the browser and show
progress on stream with an OBS / Meld browser-source overlay. No build step, no server.

## Pages
- `index.html` – the checklist (a first-visit tour explains each tab; the ? button replays it): a To-do roadmap of what to work on next, completion-mark grid (34 characters × 12 marks, normal/hard),
  all 641 achievements with search and filters, the 45 challenges, the collection page (all 717 items over 6 pages in in-game order, tickable),
  backup/restore and the overlay link builder.
- `overlay.html` – the stream overlay. Options in the URL:
  - `view=summary` (default) · `bar` · `marks` · `remaining` · `next` (to-do, `&count=4`) · `timer` · `run` (current character + marks + timer) · `splits` (your route splits) · `splitbar` (LiveSplit-style horizontal row of splits with the timer as the last cell, `&cells=6`) · `items` (collection page progress, per page) · `colpage` (one collection page at a time with icons, missing ones greyed; next page every `&pageevery=12` seconds, `&missing=1` shows only what's left)
  - List several views with commas (`view=summary,splits,run`) to rotate between them, with `&cycle=15` seconds per view
  - `timer=0` to hide the timer in the summary
  - `pin=tr|tl|br|bl|top|bottom` keeps the speedrun timer on screen on every view (corners of the browser source, or above/below the panel). DeadGod% rules need a visible timer: use this, or a separate `view=timer` source
  - `scale=1.5` to resize, `bg=1` for a dark backdrop (default is transparent), `tainted=0` to hide tainted rows in the grid
  - `room=…` to follow a sync room
  - `#code=…` to show a frozen snapshot from a save code instead of this browser's progress

## How progress is stored
Everything lives in the browser's `localStorage` on the site's origin. The overlay reads the same
storage, so it updates live when both are open in the same browser profile. In OBS, add the
checklist as a **Custom Browser Dock** and the overlay as a **Browser source**: they share storage.
Use *Download backup* or *Copy save code* to move progress between devices. *End session* also downloads a backup file automatically.

Every To-do route step is a split: when a step ticks off while the timer is going, its time is recorded.

### Cross-device sync (phone, Meld, any browser)
Turn on **Sync between devices** under *Items & settings*. It creates a random room and sends each
change as a short, signed save code through free public MQTT brokers ([HiveMQ](https://www.hivemq.com/mqtt/public-mqtt-broker/)
and [EMQX](https://www.emqx.com/en/mqtt/public-mqtt5-broker), both at once), with no account and no daily message cap.
Open the room link on your other devices; overlay links carry only the read-only key (`&watch=…`).
The newest change wins. Anyone with the room link can read and change your progress, so keep it private.
The brokers keep the latest update for devices that connect later, and every device keeps its own copy, so nothing is lost
when a broker forgets. (Sync used ntfy.sh until December 2026, but its free daily message cap ran out on long run days.)

Ticking a completion mark auto-ticks the achievements it unlocks (can be turned off in settings).

## Hosting on GitHub Pages
Push this folder to a repo, then Settings → Pages → Deploy from branch → `main` / root.

## Contact
Suggestions, feature requests and bug reports are welcome: **@Snuggie** on Discord or [**@akaSnuggie**](https://x.com/akaSnuggie) on X/Twitter.

## Credits
The To-do route is adapted from D0ggy's and neonomi's DeadGod% Repentance+ split sheet (tips paraphrased).

Achievement names and unlock conditions are summarised from the
[Binding of Isaac: Rebirth Wiki](https://bindingofisaacrebirth.wiki.gg/wiki/Achievements), CC BY-SA 3.0.
The collection page order and names come from the wiki's
[Collection Page (Repentance)](https://bindingofisaacrebirth.wiki.gg/wiki/Collection_Page_(Repentance)) (CC BY-NC-SA 3.0),
and `img/collection.png` is a sheet of the game's item sprites as shown there.
The Binding of Isaac and its art are © Edmund McMillen and Nicalis. Fan-made and not affiliated.
No code, data or art from other trackers is used.

## Viewer link (read-only)

With sync on, *Copy viewer link* gives a page anyone can open to follow progress live without being able to change it.
Every update is signed with an Ed25519 key derived from the room code and posted to a topic named after the public key
([TweetNaCl](https://tweetnacl.js.org), public domain, in `js/vendor/`). The viewer link and the overlay link carry only the
public key, so they can't be used to find the room or edit, and the viewer ignores anything not signed by an editor.
