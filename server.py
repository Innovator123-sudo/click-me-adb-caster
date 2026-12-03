#!/usr/bin/env python3
"""Click Me - a tiny local helper that casts video.mp4 to an Android TV over ADB."""

from __future__ import annotations

import json
import os
import re
import shutil
import socket
import subprocess
import sys
import threading
import time
import urllib.request
import webbrowser
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlparse

BASE = Path(__file__).resolve().parent
ADB = BASE / "adb.exe"
VIDEO = BASE / "video.mp4"

# The helper keeps its log and key backup outside the app folder because that
# folder can be protected by Windows Controlled Folder Access.
DATA_DIR = Path(os.environ.get("LOCALAPPDATA") or Path.home()) / "ClickMeAdb"
LOG_FILE = DATA_DIR / "server.log"
ADB_HOME = Path(os.environ.get("USERPROFILE") or Path.home()) / ".android"
ADB_KEY = ADB_HOME / "adbkey"

# Change these if your TV uses a different address or port.
TV_HOST = "192.168.1.72"
TV_PORT = 5555
SERIAL = f"{TV_HOST}:{TV_PORT}"
REMOTE_VIDEO = "/sdcard/Download/anydesk-video.mp4"

DEFAULT_PORT = 8000
SERVER_PORT = DEFAULT_PORT

CREATE_NO_WINDOW = 0x08000000 if os.name == "nt" else 0

state_lock = threading.Lock()
connect_lock = threading.Lock()
state = {
    "phase": "idle",
    "message": "Not connected",
    "serial": None,
    "model": None,
    "detail": None,
    "updated": time.time(),
}


def log(message: str) -> None:
    """Write to server.log and to the console when one is attached.

    The helper normally runs through pythonw.exe (no console window), so the
    console write must be optional.
    """
    line = f"[{time.strftime('%Y-%m-%d %H:%M:%S')}] {message}"
    try:
        DATA_DIR.mkdir(parents=True, exist_ok=True)
        with LOG_FILE.open("a", encoding="utf-8") as handle:
            handle.write(line + "\n")
    except OSError:
        pass
    try:
        if sys.stdout is not None:
            print(line, flush=True)
    except (OSError, ValueError):
        pass


def say(message: str = "") -> None:
    """Print only when a console exists (python.exe, not pythonw.exe)."""
    try:
        if sys.stdout is not None:
            print(message, flush=True)
    except (OSError, ValueError):
        pass


def prepare_adb_key() -> None:
    """Keep one stable ADB RSA key so the TV asks for permission only once.

    adb generates ``%USERPROFILE%\\.android\\adbkey`` the first time it runs
    and the TV remembers the matching public key after you allow it. Reusing
    that same private key on every launch is what makes auto-connect silent.
    A backup in LOCALAPPDATA keeps the identity even if the profile key is
    removed.
    """
    try:
        ADB_HOME.mkdir(parents=True, exist_ok=True)
    except OSError as exc:
        log(f"could not create {ADB_HOME}: {exc}")
        return

    DATA_DIR.mkdir(parents=True, exist_ok=True)
    for name in ("adbkey", "adbkey.pub"):
        source = ADB_HOME / name
        backup = DATA_DIR / name
        try:
            if source.exists() and not backup.exists():
                shutil.copy2(source, backup)
                log(f"saved a backup of {name}")
            elif backup.exists() and not source.exists():
                shutil.copy2(backup, source)
                log(f"restored {name} from the backup")
        except OSError as exc:
            log(f"could not prepare the {name} backup: {exc}")

    if ADB_KEY.exists():
        log(f"ADB key ready: {ADB_KEY}")
    else:
        log("ADB key not created yet; adb start-server will generate it")


def lan_ip() -> str | None:
    try:
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as sock:
            sock.connect(("8.8.8.8", 80))
            return sock.getsockname()[0]
    except OSError:
        return None


def get_state() -> dict:
    with state_lock:
        return dict(state)


def set_state(**changes) -> dict:
    with state_lock:
        state.update(changes)
        state["updated"] = time.time()
        return dict(state)


def run_adb(args: list[str], timeout: int = 20):
    if not ADB.exists():
        return 127, "", "adb.exe was not found next to server.py."
    try:
        completed = subprocess.run(
            [str(ADB), *args],
            capture_output=True,
            text=True,
            timeout=timeout,
            creationflags=CREATE_NO_WINDOW,
        )
        return completed.returncode, completed.stdout.strip(), completed.stderr.strip()
    except subprocess.TimeoutExpired:
        return 124, "", f"adb {' '.join(args)} timed out after {timeout}s."
    except OSError as exc:
        return 1, "", str(exc)


def device_state(output: str, serial: str):
    for line in output.splitlines():
        parts = line.split()
        if len(parts) >= 2 and parts[0] == serial:
            return parts[1], line
    return None, None


def do_connect() -> None:
    """Run one connection attempt, never two at the same time."""
    if not connect_lock.acquire(blocking=False):
        return
    try:
        _connect_once()
    finally:
        connect_lock.release()


def _connect_once() -> None:
    if not ADB.exists():
        set_state(
            phase="error",
            message="adb.exe is missing from the app folder.",
            detail=str(ADB),
        )
        return

    set_state(phase="connecting", message="Starting ADB…", detail=None)
    run_adb(["start-server"], timeout=20)

    # Some TVs stop accepting new ADB connections while an existing session
    # is alive, so reuse a device that is already connected.
    code, out, err = run_adb(["devices", "-l"], timeout=10)
    current, line = device_state(out, SERIAL)
    if current == "device":
        model = ""
        match = re.search(r"\bmodel:(\S+)", line or "")
        if match:
            model = match.group(1).replace("_", " ")
        log(f"connected: {line}")
        set_state(
            phase="connected",
            message=f"Connected to {model or 'the TV'}.",
            serial=SERIAL,
            model=model,
            detail=line,
        )
        return

    set_state(message=f"Connecting to {SERIAL}…")
    code, out, err = run_adb(["connect", SERIAL], timeout=25)
    text = "\n".join(part for part in (out, err) if part).strip()
    low = text.lower()
    log(f"adb connect: {text or '(no output)'}")

    needs_permission = "authenticate" in low or "unauthorized" in low
    if needs_permission:
        # The TV is reachable but still waiting for the user to allow the
        # debugging request. Keep polling until the device becomes authorized.
        set_state(
            phase="unauthorized",
            message="Allow the debugging request on your TV (tick 'Always allow').",
            detail=text,
        )
    elif "failed" in low or "cannot" in low or "unable" in low:
        # The connect attempt can time out while a previously established
        # session is still usable, so double-check the device list.
        code, out, err = run_adb(["devices", "-l"], timeout=10)
        current, line = device_state(out, SERIAL)
        if current == "device":
            model = ""
            match = re.search(r"\bmodel:(\S+)", line or "")
            if match:
                model = match.group(1).replace("_", " ")
            log(f"connected (existing session): {line}")
            set_state(
                phase="connected",
                message=f"Connected to {model or 'the TV'}.",
                serial=SERIAL,
                model=model,
                detail=line,
            )
            return
        set_state(
            phase="error",
            message="TV not reachable. Turn it on and enable network debugging. Retrying automatically…",
            detail=text,
        )
        return

    deadline = time.time() + 300
    while time.time() < deadline:
        code, out, err = run_adb(["devices", "-l"], timeout=10)
        current, line = device_state(out, SERIAL)

        if current == "device":
            model = ""
            match = re.search(r"\bmodel:(\S+)", line or "")
            if match:
                model = match.group(1).replace("_", " ")
            log(f"connected: {line}")
            set_state(
                phase="connected",
                message=f"Connected to {model or 'the TV'}.",
                serial=SERIAL,
                model=model,
                detail=line,
            )
            return

        if current == "unauthorized":
            set_state(
                phase="unauthorized",
                message="Allow the debugging request on your TV (tick 'Always allow').",
                detail=line,
            )
        elif current == "offline":
            set_state(
                phase="connecting",
                message="TV is offline. Reconnecting…",
                detail=line,
            )
            run_adb(["disconnect", SERIAL], timeout=10)
            run_adb(["connect", SERIAL], timeout=20)
        else:
            set_state(
                phase="connecting",
                message=f"Waiting for {SERIAL}…",
                detail=text,
            )

        time.sleep(2)

    set_state(
        phase="error",
        message="Timed out waiting for the TV. Retrying automatically…",
        detail=text,
    )


def start_connect() -> dict:
    with state_lock:
        if state["phase"] in ("connecting", "unauthorized"):
            return dict(state)
        state.update(
            phase="connecting",
            message="Starting ADB…",
            detail=None,
            updated=time.time(),
        )
    threading.Thread(target=do_connect, daemon=True).start()
    return get_state()


def auto_connect_loop() -> None:
    """Connect at startup and keep reconnecting when the TV comes back.

    This is what removes the need to press anything: the helper owns the ADB
    session, and the page only has to read /api/status.
    """
    time.sleep(1.0)
    while True:
        if get_state()["phase"] not in ("connecting", "unauthorized"):
            try:
                do_connect()
            except Exception as exc:  # keep the helper alive no matter what
                log(f"auto-connect failed: {exc!r}")
                set_state(
                    phase="error",
                    message="ADB helper error. Retrying automatically…",
                    detail=str(exc),
                )
        delay = 45 if get_state()["phase"] == "connected" else 15
        time.sleep(delay)


def disconnect() -> dict:
    run_adb(["disconnect", SERIAL], timeout=15)
    set_state(
        phase="idle",
        message="Not connected",
        serial=None,
        model=None,
        detail=None,
    )
    return get_state()


def launch(package: str, url: str, timeout: int = 20):
    return run_adb(
        [
            "-s", SERIAL, "shell", "am", "start",
            "-a", "android.intent.action.VIEW",
            "-d", url,
            "-t", "video/mp4",
            "-p", package,
            "-f", "0x10000000",
        ],
        timeout=timeout,
    )


def launch_generic(url: str, timeout: int = 20):
    return run_adb(
        [
            "-s", SERIAL, "shell", "am", "start",
            "-a", "android.intent.action.VIEW",
            "-d", url,
            "-t", "video/mp4",
            "-f", "0x10000000",
        ],
        timeout=timeout,
    )


def launch_ok(result) -> bool:
    code, out, err = result
    text = f"{out}\n{err}".lower()
    return code == 0 and "error" not in text and "not found" not in text


def play_on_tv():
    if not VIDEO.exists():
        return False, "video.mp4 is missing from the app folder."
    if not ADB.exists():
        return False, "adb.exe is missing from the app folder."

    code, out, err = run_adb(["devices", "-l"], timeout=10)
    current, line = device_state(out, SERIAL)
    if current != "device":
        set_state(
            phase="error",
            message="TV is not connected. Click Connect to ADB.",
            detail=f"{out}\n{err}".strip(),
        )
        return False, "The TV is not connected. Click Connect to ADB and allow the request on the TV."

    # Wake the TV and dismiss a possible keyguard.
    run_adb(["-s", SERIAL, "shell", "input", "keyevent", "224"], timeout=10)
    run_adb(["-s", SERIAL, "shell", "wm", "dismiss-keyguard"], timeout=10)

    # Stream through the ADB reverse tunnel so no firewall or LAN IP is needed.
    reverse_code, reverse_out, reverse_err = run_adb(
        ["-s", SERIAL, "reverse", f"tcp:{SERVER_PORT}", f"tcp:{SERVER_PORT}"],
        timeout=15,
    )
    reverse_ok = reverse_code == 0 and "error" not in f"{reverse_out}\n{reverse_err}".lower()

    code, package_out, package_err = run_adb(
        ["-s", SERIAL, "shell", "pm", "list", "packages"],
        timeout=25,
    )
    packages = package_out.lower()
    known_players = [
        ("org.videolan.vlc", "VLC"),
        ("com.brouken.player", "Just Player"),
        ("com.mxtech.videoplayer.ad", "MX Player"),
        ("org.xbmc.kodi", "Kodi"),
    ]
    installed = [
        (package, name)
        for package, name in known_players
        if f"package:{package}" in packages
    ]
    log(f"players found: {', '.join(name for _, name in installed) or 'none'}")

    http_url = f"http://127.0.0.1:{SERVER_PORT}/video.mp4"
    if reverse_ok:
        for package, name in installed:
            result = launch(package, http_url)
            if launch_ok(result):
                log(f"streaming to {name}: {http_url}")
                return True, f"Streaming to {name} on the TV."

    # Fallback: copy the file to the TV and let a local player open it.
    log("copying video to the TV…")
    code, push_out, push_err = run_adb(
        ["-s", SERIAL, "push", str(VIDEO), REMOTE_VIDEO],
        timeout=180,
    )
    if code != 0:
        detail = (push_err or push_out).strip()
        return False, f"Could not copy the video to the TV. {detail}"

    run_adb(
        [
            "-s", SERIAL, "shell", "am", "broadcast",
            "-a", "android.intent.action.MEDIA_SCANNER_SCAN_FILE",
            "-d", f"file://{REMOTE_VIDEO}",
        ],
        timeout=15,
    )

    file_url = f"file://{REMOTE_VIDEO}"
    for package, name in installed:
        result = launch(package, file_url)
        if launch_ok(result):
            log(f"playing with {name}: {file_url}")
            return True, f"Playing the video with {name} on the TV."

    result = launch_generic(file_url)
    if launch_ok(result):
        log(f"playing with the default player: {file_url}")
        return True, "Playing the video on the TV."

    detail = "\n".join(part for part in (result[1], result[2]) if part).strip()
    if len(detail) > 300:
        detail = detail[:300] + "…"
    return False, (
        "No video player could be opened on the TV. Install VLC on the TV, "
        "then try again." + (f" Details: {detail}" if detail else "")
    )


class Handler(BaseHTTPRequestHandler):
    server_version = "ClickMe/1.0"

    def log_message(self, fmt, *args):
        message = fmt % args
        # The page polls /api/status; logging every poll would bury real events.
        if "/api/status" in message or "/health" in message:
            return
        log(message)

    def _json(self, payload: dict, status: int = 200) -> None:
        body = json.dumps(payload).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Private-Network", "true")
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    def _static(self, name: str, content_type: str) -> None:
        path = BASE / name
        if not path.is_file():
            self.send_error(404)
            return
        body = path.read_bytes()
        self.send_response(200)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-cache")
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Private-Network", "true")
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    def _video(self) -> None:
        path = VIDEO
        if not path.is_file():
            self.send_error(404, "video.mp4 not found")
            return

        size = path.stat().st_size
        start, end = 0, size - 1
        partial = False
        range_header = self.headers.get("Range", "")
        match = re.match(r"bytes=(\d*)-(\d*)", range_header.strip())
        if match and (match.group(1) or match.group(2)):
            if match.group(1):
                start = int(match.group(1))
            if match.group(2):
                end = int(match.group(2))
            if start >= size:
                self.send_response(416)
                self.send_header("Content-Range", f"bytes */{size}")
                self.end_headers()
                return
            end = min(end, size - 1)
            partial = True

        length = end - start + 1
        self.send_response(206 if partial else 200)
        self.send_header("Content-Type", "video/mp4")
        self.send_header("Accept-Ranges", "bytes")
        self.send_header("Content-Length", str(length))
        self.send_header("Cache-Control", "no-cache")
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Private-Network", "true")
        if partial:
            self.send_header("Content-Range", f"bytes {start}-{end}/{size}")
        self.end_headers()

        if self.command == "HEAD":
            return

        try:
            with open(path, "rb") as handle:
                handle.seek(start)
                remaining = length
                while remaining > 0:
                    chunk = handle.read(min(64 * 1024, remaining))
                    if not chunk:
                        break
                    self.wfile.write(chunk)
                    remaining -= len(chunk)
        except (BrokenPipeError, ConnectionResetError):
            pass

    def do_HEAD(self):
        self.do_GET()

    def do_GET(self):
        path = urlparse(self.path).path
        if path in ("/", "/index.html"):
            self._static("index.html", "text/html; charset=utf-8")
        elif path == "/style.css":
            self._static("style.css", "text/css; charset=utf-8")
        elif path == "/script.js":
            self._static("script.js", "application/javascript; charset=utf-8")
        elif path == "/video.mp4":
            self._video()
        elif path == "/api/status":
            self._json(get_state())
        elif path == "/health":
            self._json({"ok": True})
        elif path == "/favicon.ico":
            self.send_response(204)
            self.end_headers()
        else:
            self.send_error(404)

    def do_POST(self):
        path = urlparse(self.path).path
        length = int(self.headers.get("Content-Length") or 0)
        if length:
            self.rfile.read(length)

        if path == "/api/connect":
            self._json(start_connect())
        elif path == "/api/play":
            ok, message = play_on_tv()
            self._json({"ok": ok, "message": message})
        elif path == "/api/disconnect":
            self._json(disconnect())
        else:
            self.send_error(404)

    def do_OPTIONS(self):
        self.send_response(204)
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Private-Network", "true")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type")
        self.end_headers()


class Server(ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = True


def helper_already_running(port: int = DEFAULT_PORT) -> bool:
    try:
        with urllib.request.urlopen(
            f"http://127.0.0.1:{port}/api/status", timeout=1.5
        ) as response:
            data = json.loads(response.read().decode("utf-8"))
        return isinstance(data, dict) and "phase" in data
    except Exception:
        return False


def main() -> int:
    global SERVER_PORT

    try:
        DATA_DIR.mkdir(parents=True, exist_ok=True)
        if LOG_FILE.exists() and LOG_FILE.stat().st_size > 2_000_000:
            LOG_FILE.replace(LOG_FILE.with_name("server.log.old"))
    except OSError:
        pass

    log("starting Click Me helper")

    prepare_adb_key()
    if ADB.exists():
        run_adb(["start-server"], timeout=20)
        prepare_adb_key()

    if helper_already_running():
        log("helper is already running on port 8000")
        if "--no-browser" not in sys.argv:
            webbrowser.open(f"http://127.0.0.1:{DEFAULT_PORT}/")
        return 0

    if not ADB.exists():
        log("WARNING: adb.exe is missing from this folder.")
    else:
        code, vout, verr = run_adb(["version"], timeout=10)
        if code == 0 and vout:
            log(f"ADB: {vout.splitlines()[0]}")

    if not VIDEO.exists():
        log("WARNING: video.mp4 is missing from this folder.")

    server = None
    for candidate in range(DEFAULT_PORT, DEFAULT_PORT + 20):
        try:
            server = Server(("0.0.0.0", candidate), Handler)
            SERVER_PORT = candidate
            break
        except OSError:
            continue

    if server is None:
        log("Could not find a free port.")
        return 1

    local_url = f"http://127.0.0.1:{SERVER_PORT}/"
    ip = lan_ip()
    lan_url = f"http://{ip}:{SERVER_PORT}/" if ip else None

    say("=" * 58)
    say("  Click Me - ADB video caster")
    say(f"  Local: {local_url}")
    if lan_url:
        say(f"  LAN:   {lan_url}")
    say(f"  TV:    {SERIAL}")
    say("  Running in the background. Press Ctrl+C to stop.")
    say("=" * 58)
    log(f"listening on {local_url}")

    threading.Thread(target=auto_connect_loop, daemon=True).start()

    if "--no-browser" not in sys.argv:
        threading.Timer(1.0, lambda: webbrowser.open(local_url)).start()

    try:
        server.serve_forever()
    except KeyboardInterrupt:
        say("\nStopping…")
    finally:
        server.server_close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
