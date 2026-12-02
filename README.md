# Click Me — ADB Video Caster

A white page with one large 3D red button. Connect to an Android TV over ADB,
allow the debugging request on the TV, then press the red button to play
`video.mp4` on the TV.

The video plays **natively on the TV**, not through screen mirroring, so the
TV's own hardware decoder and scaler handle playback. That avoids mirroring
lag and tearing, and the TV displays the video at its native 2K panel
resolution.

## Live Demo (GitHub Pages)

- **Live site:** https://innovator123-sudo.github.io/click-me-adb-caster/
- On the hosted GitHub Pages site, clicking the big red button plays `video.mp4` directly in your browser.
- If you also run `start.bat` locally on Windows, clicking **Connect to TV (ADB)** connects to the local ADB helper at `http://127.0.0.1:8000` to cast directly to your TV.

## Quick start

1. Turn on the TV and make sure it is on the same Wi-Fi/LAN as this PC.
2. On the TV, enable Developer options and turn on **USB debugging** (some
   TVs call it **Network debugging** or **ADB debugging**).
3. Double-click `start.bat`.
4. The page opens at `http://127.0.0.1:8000/` (the helper also prints a LAN
   address).
5. The page automatically connects to ADB. A permission dialog appears on
   the TV. Allow it.
6. Once permission is granted, the video starts playing on the TV
   automatically.
7. Press the bright red circle at any time to play it again.

If the TV is already authorized from an earlier session, it connects and
plays without showing the dialog again.

## The video

The bundled `video.mp4` is the video you supplied (768×576, 4:3, 59 seconds).
It is played in its original aspect ratio — nothing is stretched or cropped.
The TV upscales it to its own panel resolution in hardware. Upscaling a
768×576 source cannot create new detail, but native playback gives the
cleanest, tear-free result.

To use a different video, replace `video.mp4` with another browser/TV-friendly
MP4 (H.264 + AAC is the safest choice).

## How it works

- `start.bat` runs `server.py`, a tiny local Python helper.
- The helper serves the page and the video on the local machine and on the
  LAN, so other devices on the same network can open the LAN URL.
- `adb.exe` (bundled) connects to `192.168.1.72:5555`.
- The first connection makes the TV show its ADB authorization prompt. The
  page keeps polling, so allowing the prompt is enough — no second click.
- Once connected, the page automatically asks the helper to play the video.
  The helper:
  1. wakes the TV,
  2. creates an `adb reverse` tunnel so the TV can reach the local video
     server without any firewall or LAN-IP setup,
  3. opens the video in Kodi, VLC, Just Player, or MX Player if one is
     installed, or copies the file to the TV and opens it with the built-in
     player.
- The bright red circle is the replay button. **Play here instead** plays the
  video locally in the browser, which is useful for checking the file without
  the TV.

## Hosting note

The helper listens on all network interfaces so the LAN URL works. Anyone who
can open the page on your network can control the TV. Use it only on a trusted
home network. Windows Firewall may ask for permission the first time Python
listens; allow it on private networks.

## Troubleshooting

**“TV not reachable”**
- The TV is off, asleep, or not on the same network.
- Network/ADB debugging is disabled on the TV.
- The TV's IP changed. Check it in the TV's network settings and update
  `TV_HOST` near the top of `server.py`.
- Try `adb connect 192.168.1.72:5555` from a Command Prompt to see the exact
  error.

**“Allow the debugging request on your TV” stays forever**
- Look at the TV screen and accept the prompt with the remote.
- If no prompt appears, turn the TV's ADB/network debugging off and on again,
  then click **Retry connection**.
- Delete `%USERPROFILE%\.android\adbkey` and `adbkey.pub`, then reconnect to
  force a fresh prompt.

**“No video player could be opened on the TV”**
- Install **VLC for Android** on the TV from the Play Store. VLC handles the
  HTTP stream used by this app and plays almost any format.
- Then click **Connect to ADB** again and press the red button.

**The page says the helper is not running**
- Close the old Command Prompt window and double-click `start.bat` again.
- If port 8000 is busy, the helper automatically picks the next free port and
  opens the correct URL.

**Nothing appears on the TV after pressing the red button**
- Make sure the TV is awake and not on its home screen with a screensaver.
- Use the TV remote to check for a newly opened player.
- Check the Command Prompt window for the exact ADB output.

## Files

- `index.html` — page structure
- `style.css` — white page, 3D red button, player and status screens
- `script.js` — connect/play UI and local preview
- `server.py` — local helper and ADB casting logic
- `start.bat` — starts the helper and opens the page
- `adb.exe`, `AdbWinApi.dll`, `AdbWinUsbApi.dll` — bundled Android platform-tools
- `video.mp4` — the video that is cast to the TV
