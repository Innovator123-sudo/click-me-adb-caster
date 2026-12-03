# Click Me — ADB Video Caster

A white page with one large 3D red button. It connects to an Android TV over
ADB and plays `video.mp4` on the TV at its native resolution.

The video plays **natively on the TV**, not through screen mirroring, so the
TV's own hardware decoder and scaler handle playback. That avoids mirroring
lag and tearing, and the TV displays the video at its native 2K panel
resolution.

## Live site

- **Hosted page:** https://innovator123-sudo.github.io/click-me-adb-caster/
- If the helper is installed on the PC, the hosted page finds it at
  `http://127.0.0.1:8000` and casts to the TV just like the local page.
- Without the helper it shows a preview and the red button plays the video in
  the browser.

## No start.bat needed (recommended setup)

The helper can start automatically when you sign in to Windows:

1. Right-click `install-autostart.ps1` → **Run with PowerShell** (once).
   On this PC it is already installed.
2. That creates **Click Me ADB Caster** in your Startup folder, running
   `server.py` through `pythonw.exe` with no console window.
3. `server.py` connects to the TV on its own and keeps retrying until the TV
   is available. Open the page whenever you want to cast.

The helper also has a **Start menu → Click Me ADB Caster** shortcut that opens
the page. `start.bat` still works as a manual fallback; it is not required.

To remove the automatic startup, run `remove-autostart.ps1` (or delete the
shortcut from `shell:startup`).

## Quick start

1. Turn on the TV and make sure it is on the same Wi-Fi/LAN as this PC.
2. On the TV, enable Developer options and turn on **USB debugging** (some
   TVs call it **Network debugging** or **ADB debugging**).
3. Open `http://127.0.0.1:8000/` (or the LAN address printed by the helper).
4. If the TV shows its ADB authorization prompt, allow it and tick
   **Always allow from this computer**. This is needed only the first time.
5. The page connects and starts the video automatically. The success screen
   hides after about 4 seconds.
6. Press the bright red circle at any time to play it again.

## The ADB key (why it reconnects silently)

ADB identifies this PC with an RSA key pair in `%USERPROFILE%\.android\`:

- `adbkey` — private key
- `adbkey.pub` — public key, generated automatically from the private key

The TV stores the public key when you allow the debugging request. The helper
reuses exactly the same private key on every launch, so after the first
approval the TV accepts this PC without asking again.

The helper also keeps a backup in `%LOCALAPPDATA%\ClickMeAdb\adbkey` and
restores it if the profile key is ever lost. The key is never uploaded to
GitHub (it is in `.gitignore`).

If you deliberately want a fresh prompt (for example after selling the PC),
delete `%USERPROFILE%\.android\adbkey`, `adbkey.pub`, and the backup, then
reconnect.

## The video

The bundled `video.mp4` is 768×576 (4:3, 59 seconds). It is played in its
original aspect ratio — nothing is stretched or cropped. The TV upscales it to
its own panel resolution in hardware. Upscaling a 768×576 source cannot create
new detail, but native playback gives the cleanest, tear-free result.

To use a different video, replace `video.mp4` with another browser/TV-friendly
MP4 (H.264 + AAC is the safest choice).

## How it works

- `server.py` is a tiny local Python helper. It serves the page and the video
  on port 8000 and connects to the TV at `192.168.1.72:5555`.
- At startup it reuses the saved ADB key, connects to the TV, and keeps a
  background watchdog running so it reconnects when the TV comes back.
- Once connected, the page automatically asks the helper to play the video.
  The helper:
  1. wakes the TV,
  2. creates an `adb reverse` tunnel so the TV can reach the local video
     server without any firewall or LAN-IP setup,
  3. opens the video in Kodi, VLC, Just Player, or MX Player if one is
     installed, or copies the file to the TV and opens it with the built-in
     player.
- **Play here instead** plays the video locally in the browser.

## Hosting note

The helper listens on all network interfaces so the LAN URL works. Anyone who
can open the page on your network can control the TV. Use it only on a trusted
home network. Windows Firewall may ask for permission the first time Python
listens; allow it on private networks.

## Troubleshooting

**“TV not reachable”**
- The TV is off, asleep, or not on the same network. The helper retries every
  15 seconds automatically.
- Network/ADB debugging is disabled on the TV.
- The TV's IP changed. Check it in the TV's network settings and update
  `TV_HOST` near the top of `server.py`.
- Try `adb connect 192.168.1.72:5555` from a Command Prompt to see the exact
  error.

**“Allow the debugging request on your TV” stays forever**
- Look at the TV screen and accept the prompt with the remote.
- Tick **Always allow from this computer** so it does not come back.
- If no prompt appears, turn the TV's ADB/network debugging off and on again.
  The helper keeps polling, so no page reload is needed.

**“No video player could be opened on the TV”**
- Install **VLC for Android** on the TV from the Play Store. VLC handles the
  HTTP stream used by this app and plays almost any format.
- Then press the red button again.

**The page says the helper is not running**
- Run `install-autostart.ps1` once, or start `start.bat` manually.
- Check `%LOCALAPPDATA%\ClickMeAdb\server.log` for the exact ADB output.
- If port 8000 is busy, the helper picks the next free port and opens the
  correct URL. The hosted page only probes port 8000.

**Nothing appears on the TV after pressing the red button**
- Make sure the TV is awake and not on its home screen with a screensaver.
- Use the TV remote to check for a newly opened player.
- Check `%LOCALAPPDATA%\ClickMeAdb\server.log` for details.

## Files

- `index.html` — page structure
- `style.css` — white page, 3D red button, player and status screens
- `script.js` — connect/play UI, helper detection, local preview
- `server.py` — local helper, ADB auto-connect and casting logic
- `start.bat` — manual fallback launcher
- `install-autostart.ps1` / `remove-autostart.ps1` — sign-in startup shortcut
- `adb.exe`, `AdbWinApi.dll`, `AdbWinUsbApi.dll` — bundled Android platform-tools
- `video.mp4` — the video that is cast to the TV
