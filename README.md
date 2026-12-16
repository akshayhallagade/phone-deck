# Phone Deck

Turn your Android phone into a Stream Deck-style button pad for your Windows PC.
A small agent runs on the PC and serves a web app over your Wi-Fi. Open it on the
phone, pair once with a QR code and PIN, and tap buttons to run shortcuts,
commands, apps and media controls on the PC.

It comes with three pages of coding buttons:

| Page | Buttons |
|---|---|
| **Code** (VS Code) | Command Palette, Quick Open, Terminal, Sidebar, Save All, Format, Comment, Search, Go to Definition, Rename, Back/Forward, Run/Debug, Stop, Split, Close Tab, Problems, Git panel, Undo/Redo |
| **Git & Dev** | git status / pull / push / log / diff / branches / stash (output shown on the phone), open terminal, `npm run dev`, `npm test`, `npm install`, open project in VS Code or Explorer, localhost:3000 / :5173, GitHub, Claude, MDN, `console.log` and TODO snippets |
| **Media & PC** | Play/pause, prev/next, volume, mute, Spotify, show desktop, task view, screenshot, clipboard history, copy/paste, emoji panel, Explorer, Task Manager, Settings, Alt+Tab, lock PC |

Every button can be edited, moved or deleted from the phone, and you can add pages.

---

## Windows setup (about 5 minutes)

### 1. Install Node.js
Open **PowerShell** and run:
```powershell
winget install OpenJS.NodeJS.LTS
```
Close and reopen PowerShell afterwards. Check it with `node -v` (needs v20 or newer).
No winget? Download the LTS installer from https://nodejs.org.

### 2. Get Phone Deck onto your PC
Put the `phone-deck` folder somewhere permanent, for example `C:\Users\<you>\phone-deck`.

### 3. Start it
Double-click **`start.bat`**. The first run installs dependencies (needs internet once).

A console window shows a QR code and a 6-digit PIN, and your browser opens the
pairing page at `http://localhost:8765/pair`.

If Windows Firewall asks about Node.js, tick **Private networks** and click **Allow**.
(Missed it? Right-click `scripts\allow-firewall.bat` → *Run as administrator*.)

### 4. Pair your phone
1. Connect the phone to the **same Wi-Fi** as the PC.
2. Scan the QR code with the phone camera (or type the address, e.g. `http://192.168.1.20:8765`, into Chrome).
3. Enter the PIN. Done: the deck appears.

Each PIN pairs one phone and then changes. Manage paired phones on the pairing page.

### 5. Set your project folder
On the phone tap **⚙️ → Project folder** and enter the repo you work in, e.g.
`C:\Users\you\code\my-app`. The git and npm buttons run there (`{projectDir}`).

### 6. Install the Android app (recommended)
The Android app runs the deck full screen, scans the QR code, vibrates on press and keeps the screen awake.

1. On the PC, double-click `android\build-apk.bat` (needs Android Studio installed; first build takes a few minutes).
2. With Phone Deck running, open `http://YOUR-PC-IP:8765/app.apk` on the phone (the pairing page shows a QR for it), and install it.
   Android will ask you to allow installs from your browser once.
3. Open **Phone Deck**, tap **scan qr code**, scan the QR on the PC, and enter the PIN.

The app shows the deck straight from your PC, so updating the PC side updates the app's screens too.

### 6b. Or use it in Chrome
- **Home screen icon:** in Chrome tap **⋮ → Add to Home screen**.
- **True full-screen app** (no address bar, works offline from the home screen):
  Chrome only installs PWAs from secure origins, so allow your PC's address once:
  1. Open `chrome://flags/#unsafely-treat-insecure-origin-as-secure` on the phone.
  2. Enter your deck address, e.g. `http://192.168.1.20:8765`, set the flag to **Enabled**, relaunch Chrome.
  3. Open the deck again and choose **⋮ → Install app**.
  This also enables "Keep screen on" and the Copy button in command output.
- Or just use **⚙️ → Full screen** inside the app.

If Chrome shows a "connection is not secure" warning for the address, choose to continue: the traffic
stays on your home network.

### 7. Start automatically with Windows (optional)
```powershell
powershell -ExecutionPolicy Bypass -File scripts\autostart-on.ps1
```
Undo with `scripts\autostart-off.ps1`.

---

## Editing buttons

Tap ✏️ to enter edit mode (buttons wiggle).

- **Tap a button** to change its label, emoji icon, color and action. **Test** runs it without saving.
- **Tap an empty slot (+)** to add a button.
- **Move:** open a button, tap *Move*, then tap the slot to swap with.
- **Pages:** tap *+ Page* to add one; tap the active page tab to rename, reorder or delete it.
- **Grid size:** ⚙️ → Columns / Rows (default 4 × 5; try 5 × 3 for landscape).
- **Backup / share:** ⚙️ → Export / Import (JSON).
- Swipe left/right on the grid to change pages.

### Live tiles
Any button can also show a value that updates by itself. In the button editor pick a **Live tile**:

| Live tile | Shows |
|---|---|
| Git branch & changes | Current branch, number of changed files, commits ahead/behind. Green dot = clean, orange = uncommitted changes. |
| Website / dev server up? | UP or DOWN for a URL such as `http://localhost:3000`, with response time. |
| CPU usage / Memory usage | Percentage with a bar along the bottom. |
| Clock | Time and date. |
| Command output | First line of any command's output, refreshed every N seconds (e.g. `node -v`, `docker ps -q \| find /c /v ""`). |

The button still runs its normal action when tapped, and its tile refreshes right after.
Tiles only update while a phone is connected.

### Macros
Pick **Macro (several steps)** and write one step per line:
```
# save everything in VS Code, then run tests
key ctrl+k s
wait 300
terminal npm test
```
Steps: `key <shortcut>`, `text <text>` (`\n` = Enter), `enter`, `wait <ms>`, `run <command>` (hidden, in the
project folder), `terminal <command>` (new window), `open <url>`, `launch <app>`, `media <playpause|next|prev|volup|voldown|mute>`.
Lines starting with `#` are comments.

### Auto-switch pages (profiles)
Each page can be linked to PC apps. When one of them is focused on the PC, the phone jumps to that page.
In edit mode tap the active page tab, then fill in *Switch to this page when these PC apps are focused*
(process names, e.g. `Code, WindowsTerminal, chrome, Spotify`). Focus the app on the PC and tap **+ Add focused app**
to fill in the exact name. Turn it off in ⚙️ → *Switch pages with the focused PC app*.

Defaults: **Code** ← VS Code, **Git & Dev** ← Windows Terminal / cmd / PowerShell, **Media & PC** ← Spotify.

> Updating from v0.1? Your existing buttons are kept. To get the new default tiles and macros, use
> ⚙️ → **Reset buttons** (this replaces your current layout; Export it first if you changed it).

### Action types

| Action | What it does | Example |
|---|---|---|
| Keyboard shortcut | Sends keys to the focused window. Chords are separated by spaces. | `ctrl+shift+p`, `win+shift+s`, `ctrl+k s` |
| Type text | Types a snippet, optionally presses Enter. | `git commit -m ""` |
| Open app / file / folder | Opens anything Windows can `start`. | `code`, `notepad`, `C:\Tools\app.exe`, `spotify:`, `ms-settings:` |
| Open website | Opens a URL in your default browser. | `http://localhost:3000` |
| Run command / script | Runs in `cmd.exe`. Show output on phone, open a new terminal window, or run silently. | `git status`, `npm run dev`, `python script.py` |
| Media / volume | Play/pause, next, previous, stop, volume, mute. | |
| Windows | Lock, sleep, Task Manager, Explorer, Settings. | |
| Macro | Runs several steps in order (see above). | |
| Go to page | Switches page on the phone (use it like a folder). | |

Key names: `ctrl alt shift win`, `a`–`z`, `0`–`9`, `f1`–`f24`, `enter esc tab space backspace delete insert
home end pageup pagedown up down left right`, `` ` - = [ ] \ ; ' , . / ``, `printscreen`, `num0`–`num9`,
`volumeup volumedown mute playpause medianext mediaprev`.

Variables usable in any field: `{projectDir}`, `{home}`.

---

## Troubleshooting

| Problem | Fix |
|---|---|
| Phone can't open the page | Same Wi-Fi? Run `scripts\allow-firewall.bat` as admin, and set the Wi-Fi to **Private** in Windows Settings → Network. Guest/office networks often block device-to-device traffic. |
| QR shows the wrong IP (VPN, WSL, Hyper-V) | The pairing page has a "Wrong network?" picker with your other addresses. |
| Shortcuts don't reach an app | Windows blocks input into apps running **as administrator** unless Phone Deck also runs as admin. |
| Red dot / "Not connected" | The PC agent isn't running or the PC went to sleep. It reconnects automatically. |
| Phone says "no longer paired" | The phone was removed on the pairing page; pair again with the new PIN. |
| Port 8765 is taken | Set `"port"` in `%APPDATA%\PhoneDeck\settings.json`, or run with `set PORT=9000 && start.bat`. |

Your buttons, settings and paired phones live in `%APPDATA%\PhoneDeck\`
(`deck.json`, `settings.json`, `clients.json`). Delete `deck.json` to get the defaults back.

## Security notes
- Only phones that paired with a PIN can connect. Tokens are stored hashed on the PC; revoke them on the pairing page.
- Five wrong PINs from one device lock it out for a minute and rotate the PIN.
- The pairing page and device management only work from the PC itself (`localhost`).
- A paired phone can run any command on your PC, by design. Only pair your own devices and use it on trusted networks.
- Traffic is plain HTTP/WebSocket on your LAN; don't expose port 8765 to the internet.

---

## Project layout

```
src/server.js            HTTP + WebSocket server, pairing
src/store.js             settings / deck / paired phones (JSON in %APPDATA%\PhoneDeck)
src/actions/*.js         one file per action type (registry in index.js)
src/tiles/*.js           live tile providers (registry + polling in index.js)
android/                 Android app (WebView shell + QR scan, haptics, keep-awake); build-apk.bat
src/platform/            Windows input (SendInput via a PowerShell helper), launching, commands
public/                  phone web app (no build step) + PC pairing page
defaults/deck.json       default coding deck
test/                    `npm test`
```

### Adding an action type (for later phases)
Create `src/actions/myaction.js`:
```js
module.exports = {
  type: 'myaction',
  name: 'My action',
  icon: '🧩',
  fields: [{ key: 'thing', label: 'Thing', type: 'text', required: true }], // text | textarea | select | checkbox | number | page
  async run({ thing }, ctx) { /* do it */ return { message: 'Done' }; },
};
```
and add it to the list in `src/actions/index.js`. The phone's button editor builds its form from `fields`
automatically. Return `{ output: { title, text } }` to show a result sheet on the phone.

### Adding a live tile provider
Create `src/tiles/mytile.js` with `{ type, name, icon, fields, minInterval, defaultInterval, async read(params, ctx) }`
where `read` returns `{ value, sub?, state?: 'ok'|'warn'|'bad', level?: 0..1 }`, and add it to `src/tiles/index.js`.

Planned next: OBS integration.
