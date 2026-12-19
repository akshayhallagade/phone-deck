# Phone Deck

Turn your Android phone into a remote control for your Windows PC.
A small agent runs on the PC and serves the phone app over your Wi-Fi (or over Tailscale when you're away).
Pair the phone once, then control media, browsers, files, screens, games, Docker and more from it.

## What's on the phone

The phone shows full-screen pages (landscape). Open the menu to switch between them.

| Page | What it does |
|---|---|
| **Media** | Everything playing on the PC (Spotify, browser tabs, VLC…): play/pause, seek, art, per-app volume. Spotify library, queue and devices if you connect Spotify. OBS controls. |
| **Web** | Each browser (Chrome, Edge, Brave, Vivaldi) with its profiles: open tabs (switch / close), bookmarks, downloads, your favourite sites, and the dev servers running on the PC. |
| **Files** | A file explorer for the PC: browse, search, copy/move, rename, delete (to the Recycle Bin), send files to the phone, upload from the phone. |
| **Focus** | Who is using the mic/camera, a real mic mute, Teams/Zoom/Meet keys, and a focus timer with Do Not Disturb. |
| **Games** | Installed games from Steam, Epic, Xbox, GOG, EA, Battle.net, Riot and `X:\Games` folders, what's running, play time today, controller battery, clips and screenshots. |
| **Display** | Screens, windows (move, snap, close), virtual desktops, saved window layouts, live view of a screen, night light, dark mode, laptop brightness and resolution. |
| **Quick** | Wi-Fi, Bluetooth, hotspot, and the **power** tab: sleep, restart, shut down, timers, battery health. |
| **Sys** | CPU, memory, disk, network, GPU, top programs (end one), PC details. |
| **Docker** | Containers by project, start/stop, logs, a shell on the PC, images and clean-up. |

The **start** button opens your Start-menu apps and the phone settings.
Hide pages you don't use in the PC settings window (*Pages on the phone*).

The original button grid (shortcuts, commands, macros, live tiles) is still there:
turn on **classic deck** in the phone settings. See [Classic deck](#classic-deck) below.

---

## Windows setup

### Option A: installer
Run `PhoneDeck-Setup-<version>.exe` (built with `pc\installer\build.ps1`). It brings its own Node.js,
starts Phone Deck at sign-in and adds a **Phone Deck** app to the Start menu.

### Option B: from this folder
1. Install Node.js **22.5 or newer**: `winget install OpenJS.NodeJS.LTS`, then reopen PowerShell and check `node -v`.
2. Put the `phone-deck` folder somewhere permanent.
3. Double-click **`Setup Phone Deck.cmd`**. It installs the packages, starts Phone Deck at sign-in,
   adds shortcuts, allows it through the firewall (asks for admin), starts it and opens the pairing page.
   Run `"Setup Phone Deck.cmd" -Check` first to see what it would do without changing anything.

Just trying it? `pc\scripts\start.bat` runs it in a console window instead.

Phone Deck then lives in the tray by the clock:
- **green** = a phone is connected, **grey** = none, **red** = a problem (hover to read it).
- Right-click for *Pair a phone*, *Settings*, *Open log*, *Restart*, *Quit*.

### Pair your phone
1. Install the Android app (below), or open `http://YOUR-PC-IP:8765` in Chrome on the phone.
2. The phone looks for PCs on your Wi-Fi. Tap yours.
3. Click **Allow** on the PC. Done.

Other ways in:
- **QR code / PIN:** on the phone tap *scan qr or use a pin* and scan the code on the PC's pairing page, or type its 6-digit PIN.
- **Tailscale:** a phone signed in to the same Tailscale account as the PC pairs by itself.

### The Android app (recommended)
Full screen, QR scanning, vibration, keeps the screen awake, saves files from the PC to the phone's Downloads,
and wakes the PC over Wi-Fi.

1. Build it once: double-click `mobile\android\build-apk.bat` (needs Android Studio).
2. Open `http://YOUR-PC-IP:8765/app.apk` on the phone (the pairing page shows a QR for it) and install it.

The app shows the pages straight from your PC, so updating the PC updates the screens too.
When the PC has a newer app, the phone offers to update.

### Use it away from home (Tailscale)
Install Tailscale on the PC (`winget install Tailscale.Tailscale`) and on the phone, and sign in to the same account on both.
The phone then reaches the PC anywhere, encrypted. In the PC settings window you can also make Phone Deck
answer **only** over Tailscale.

### Optional: restart or shut down from the sign-in screen
`"Setup Phone Deck.cmd" -BootHelper` adds a small helper that runs before anyone signs in
and lets paired phones restart or shut the PC down. Remove it with `"Setup Phone Deck.cmd" -RemoveBootHelper`.

---

## The PC settings window

Open it from the tray icon or the **Phone Deck** app. It has:

- **Overview** and **Problems** (helpers that keep failing, an expired Spotify login…).
- **Connection:** how phones pair on Wi-Fi (*Allow on the PC* or no check), Tailscale auto-pair, Tailscale only.
- **Pages on the phone:** hide pages.
- **Accounts:** Spotify (your own developer Client ID) and game stores (Steam key, Epic sign-in) for your full game library.
- **Games:** add games by hand or hide them.
- **Paired phones:** see and remove them.
- **Log:** the latest lines of `agent.log`.

---

## Classic deck

A grid of buttons you design yourself. Turn it on in the phone settings (*classic deck*).
It starts with three pages: **Code** (VS Code shortcuts), **Git & Dev** (git and npm commands, dev links)
and **Media & PC**.

Tap ✏️ to edit (buttons wiggle):
- **Tap a button** to change its label, icon, color and action. **Test** runs it without saving.
- **Tap an empty slot (+)** to add a button.
- **Pages:** *+ Page* adds one; tap the active page tab to rename, reorder or delete it.
- **Backup / share:** ⚙️ → Export / Import (JSON).

Set **⚙️ → Project folder** to the repo you work in: git and npm buttons run there (`{projectDir}`).

### Action types

| Action | What it does | Example |
|---|---|---|
| Keyboard shortcut | Sends keys to the focused window. Chords are separated by spaces. | `ctrl+shift+p`, `ctrl+k s` |
| Type text | Types a snippet, optionally presses Enter. | `git commit -m ""` |
| Open app / file / folder | Opens anything Windows can `start`. | `code`, `C:\Tools\app.exe`, `spotify:`, `ms-settings:` |
| Open website | Opens a URL in your default browser. | `http://localhost:3000` |
| Run command / script | Runs in `cmd.exe`: output on the phone, a new terminal window, or silently. | `git status`, `npm run dev` |
| Media / volume | Play/pause, next, previous, stop, volume, mute. | |
| Windows | Lock, sleep, Task Manager, Explorer, Settings. | |
| OBS Studio | Record, pause, stream, virtual cam, switch scene, mute a source. | |
| Macro | Several steps in order (see below). | |
| Go to page | Switches page on the phone (use it like a folder). | |

Key names: `ctrl alt shift win`, `a`–`z`, `0`–`9`, `f1`–`f24`, `enter esc tab space backspace delete insert
home end pageup pagedown up down left right`, `` ` - = [ ] \ ; ' , . / ``, `printscreen`, `num0`–`num9`,
`volumeup volumedown mute playpause medianext mediaprev`.

Variables usable in any field: `{projectDir}`, `{home}`.

### Macros
One step per line:
```
# save everything in VS Code, then run tests
key ctrl+k s
wait 300
terminal npm test
```
Steps: `key <shortcut>`, `text <text>` (`\n` = Enter), `enter`, `wait <ms>`, `run <command>` (hidden, in the
project folder), `terminal <command>` (new window), `open <url>`, `launch <app>`, `media <playpause|next|prev|volup|voldown|mute>`,
`page <name>`. Lines starting with `#` are comments.

### Live tiles
A button can show a value that updates by itself: git branch & changes, website up/down, CPU, memory,
clock, or the first line of any command. Tiles only update while a phone is connected.

### Auto-switch pages
Link a page to PC apps (e.g. `Code, WindowsTerminal, Spotify`): when one is focused on the PC, the phone jumps to that page.
Set it by tapping the active page tab in edit mode.

---

## Troubleshooting

| Problem | Fix |
|---|---|
| Phone can't find or open the PC | Same Wi-Fi? If your Wi-Fi is set to **Public**, the pairing page and settings window show a **Make it Private** button (only for your home network). Still stuck: run `pc\scripts\allow-firewall.bat` as admin. Guest/office networks often block device-to-device traffic. |
| Wrong address on the pairing page (VPN, WSL, Hyper-V) | The pairing page has a "Wrong network?" picker with your other addresses. |
| Shortcuts don't reach an app | Windows blocks input into apps running **as administrator** unless Phone Deck also runs as admin. |
| Tray icon is red | Hover it, or open the settings window: *Problems* says what is failing. |
| Phone says "no longer paired" | The phone was removed in the settings window; pair again. |
| Port 8765 is taken | Set `"port"` in `%APPDATA%\PhoneDeck\settings.json`, or run with `set PORT=9000 && pc\scripts\start.bat`. |

Everything Phone Deck keeps lives in `%APPDATA%\PhoneDeck\` (`settings.json`, `deck.json`, `clients.json`,
`agent.log`, and a few files for Spotify, games, sites and workspaces). Delete `deck.json` to get the default buttons back.

## Security notes
- Only paired phones can connect. Their login tokens are stored hashed on the PC; remove phones in the settings window.
- Five wrong PINs from one device lock it out for a minute and change the PIN.
- The pairing page and settings only work from the PC itself (`localhost`).
- A paired phone can run any command on your PC, by design. Only pair your own devices.
- Keep Wi-Fi pairing on **Allow on the PC**. *No check* lets anyone on your Wi-Fi pair.
- Traffic on Wi-Fi is plain HTTP on your home network; Tailscale traffic is encrypted. Don't expose port 8765 to the internet.
- Spotify, Steam and Epic logins stay on the PC (in `%APPDATA%\PhoneDeck`) and never reach the phone.

---

## Project layout

Two halves: `pc/` runs on Windows, `mobile/` runs on the phone.
The only link between them: the PC backend sends the phone the files in `mobile/web`.

```
pc/                          everything on the PC  (run npm commands in here)
  backend/server.js          HTTP + WebSocket server, pairing, tray, PC-only settings API
  backend/run.js             keeps the agent running (restarts it if it crashes), writes agent.log
  backend/hub.js             the phone pages: web, files, windows, display, apps; routes to the modules below
  backend/focus.js power.js quick.js docker.js games.js watch.js spotify.js obs.js accounts.js
  backend/store.js           settings / deck / paired phones (JSON in %APPDATA%\PhoneDeck)
  backend/actions/*.js       classic deck action types (registry in index.js)
  backend/tiles/*.js         classic deck live tiles (registry + polling in index.js)
  backend/platform/          Windows helpers in PowerShell (winhub.ps1 does most of it), key names, tray icons
  backend/boot.js            the sign-in screen helper
  ui/                        PC screens: pair.html and settings.html
  desktop/                   the Phone Deck Windows app (a window around the PC screens)
  installer/                 Inno Setup installer; build.ps1
  scripts/                   setup.ps1, uninstall.ps1, start.bat, allow-firewall.bat
  defaults/deck.json         default classic deck
  test/                      `npm test`
mobile/                      everything on the phone
  web/                       phone screens (app.js = classic deck, zones.js = the pages)
  android/                   Android app (WebView shell); build-apk.bat
dist/                        build output: PhoneDeck.apk, the installer (not in git)
```

### Adding a classic deck action type
Create `pc/backend/actions/myaction.js`:
```js
module.exports = {
  type: 'myaction',
  name: 'My action',
  icon: '🧩',
  fields: [{ key: 'thing', label: 'Thing', type: 'text', required: true }], // text | textarea | select | checkbox | number | page
  async run({ thing }, ctx) { /* do it */ return { message: 'Done' }; },
};
```
and add it to the list in `pc/backend/actions/index.js`. The phone's button editor builds its form from `fields`.
Return `{ output: { title, text } }` to show a result sheet on the phone.

### Adding a live tile provider
Create `pc/backend/tiles/mytile.js` with `{ type, name, icon, fields, minInterval, defaultInterval, async read(params, ctx) }`
where `read` returns `{ value, sub?, state?: 'ok'|'warn'|'bad', level?: 0..1 }`, and add it to `pc/backend/tiles/index.js`.
