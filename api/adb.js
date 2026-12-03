const { execFile } = require("child_process");
const fs = require("fs");
const path = require("path");

const ADB_SRC = path.join(__dirname, "bin", "adb");
const ADB_TMP = "/tmp/adb";
const ADB_HOME = "/tmp/adb-home";
const ANDROID_DIR = path.join(ADB_HOME, ".android");

const ADB_ENV = {
  ...process.env,
  HOME: ADB_HOME,
  ANDROID_SDK_HOME: ADB_HOME,
  ANDROID_USER_HOME: ANDROID_DIR,
  ANDROID_ADB_SERVER_PORT: "5037",
};

const KNOWN_PLAYERS = [
  ["org.videolan.vlc", "VLC"],
  ["com.brouken.player", "Just Player"],
  ["com.mxtech.videoplayer.ad", "MX Player"],
  ["org.xbmc.kodi", "Kodi"],
];

function ensureAdbBinary() {
  try {
    fs.accessSync(ADB_SRC, fs.constants.X_OK);
    return ADB_SRC;
  } catch {
    if (!fs.existsSync(ADB_TMP)) {
      fs.copyFileSync(ADB_SRC, ADB_TMP);
    }
    fs.chmodSync(ADB_TMP, 0o755);
    return ADB_TMP;
  }
}

function ensureAdbKey() {
  fs.mkdirSync(ANDROID_DIR, { recursive: true, mode: 0o700 });
  const keyB64 = String(process.env.ADB_KEY_B64 || "").trim();
  const pubB64 = String(process.env.ADB_PUB_B64 || "").trim();
  if (keyB64) {
    fs.writeFileSync(path.join(ANDROID_DIR, "adbkey"), Buffer.from(keyB64, "base64"), { mode: 0o600 });
  }
  if (pubB64) {
    fs.writeFileSync(path.join(ANDROID_DIR, "adbkey.pub"), Buffer.from(pubB64, "base64"), { mode: 0o644 });
  }
}

function runAdb(args, timeoutMs = 10000) {
  const bin = ensureAdbBinary();
  ensureAdbKey();
  return new Promise((resolve) => {
    execFile(bin, args, { timeout: timeoutMs, env: ADB_ENV, maxBuffer: 1024 * 1024 }, (err, stdout, stderr) => {
      const code = err ? (typeof err.code === "number" ? err.code : 1) : 0;
      resolve({
        code,
        out: String(stdout || "").trim(),
        err: String(stderr || "").trim(),
      });
    });
  });
}

function isPrivateOrLocalHost(host) {
  if (!host) return false;
  const low = host.toLowerCase();
  if (low === "localhost" || low.endsWith(".local")) return true;
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host)) {
    const o = host.split(".").map(Number);
    if (o.some((n) => n < 0 || n > 255)) return true;
    if (o[0] === 10 || o[0] === 127 || o[0] === 0) return true;
    if (o[0] === 172 && o[1] >= 16 && o[1] <= 31) return true;
    if (o[0] === 192 && o[1] === 168) return true;
    if (o[0] === 169 && o[1] === 254) return true;
    if (o[0] === 100 && o[1] >= 64 && o[1] <= 127) return true;
    if (o[0] >= 224) return true;
    return false;
  }
  if (host.includes(":")) {
    return low === "::1" || low.startsWith("fe80") || low.startsWith("fc") || low.startsWith("fd");
  }
  return false;
}

function isValidPublicHost(host) {
  if (!host || host.length > 253 || isPrivateOrLocalHost(host)) return false;
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host)) {
    return host.split(".").every((part) => Number(part) >= 0 && Number(part) <= 255);
  }
  if (/^[0-9a-fA-F:]+$/.test(host) && host.includes(":")) {
    return true;
  }
  return /^[a-zA-Z0-9]([a-zA-Z0-9.-]{0,251}[a-zA-Z0-9])?$/.test(host);
}

function parseHostPort(rawHost, rawPort) {
  const cleaned = String(rawHost || "").trim().replace(/^https?:\/\//i, "").replace(/\/.*$/, "");
  let host = cleaned;
  let port = Number(rawPort) || 5555;

  const ipv6Match = /^\[([^\]]+)\]:(\d+)$/.exec(cleaned);
  if (ipv6Match) {
    host = ipv6Match[1];
    port = Number(ipv6Match[2]) || port;
  } else if (/^\[([^\]]+)\]$/.test(cleaned)) {
    host = cleaned.slice(1, -1);
  } else if (!cleaned.includes("::") && /^([^:]+):(\d+)$/.test(cleaned)) {
    const idx = cleaned.lastIndexOf(":");
    host = cleaned.slice(0, idx);
    port = Number(cleaned.slice(idx + 1)) || port;
  }

  port = Math.max(1, Math.min(65535, Math.floor(port) || 5555));
  return { host, port };
}

function formatSerial(host, port) {
  return host.includes(":") ? `[${host}]:${port}` : `${host}:${port}`;
}

async function readBody(req) {
  if (req.body && typeof req.body === "object") return req.body;
  if (typeof req.body === "string" && req.body.trim()) {
    try {
      return JSON.parse(req.body);
    } catch {
      return {};
    }
  }
  if (req.method === "GET" || req.method === "HEAD") return {};
  return new Promise((resolve) => {
    let data = "";
    req.on("data", (chunk) => {
      data += chunk;
      if (data.length > 65536) req.destroy();
    });
    req.on("end", () => {
      try {
        resolve(data.trim() ? JSON.parse(data) : {});
      } catch {
        resolve({});
      }
    });
    req.on("error", () => resolve({}));
  });
}

function deviceState(output, serial) {
  for (const line of String(output || "").split(/\r?\n/)) {
    const parts = line.trim().split(/\s+/);
    if (parts.length >= 2 && parts[0] === serial) {
      return { state: parts[1], line };
    }
  }
  return { state: null, line: null };
}

function extractModel(line) {
  const m = /\bmodel:(\S+)/.exec(line || "");
  return m ? m[1].replace(/_/g, " ") : "";
}

function launchOk(res) {
  const txt = `${res.out}\n${res.err}`.toLowerCase();
  return res.code === 0 && !txt.includes("error") && !txt.includes("not found");
}

function validateBridgeUrl(raw) {
  const s = String(raw || "").trim();
  if (!s) return null;
  let parsed;
  try {
    parsed = new URL(s);
  } catch {
    return null;
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return null;
  if (isPrivateOrLocalHost(parsed.hostname)) return null;
  return parsed.origin;
}

async function readEdgeBridgeUrl() {
  const conn = String(process.env.EDGE_CONFIG || "").trim();
  if (!conn) return "";
  try {
    const parsed = new URL(conn);
    const token = parsed.searchParams.get("token") || "";
    const base = `${parsed.origin}${parsed.pathname.replace(/\/$/, "")}`;
    const itemUrl = `${base}/item/bridgeUrl${token ? `?token=${encodeURIComponent(token)}` : ""}`;
    const resp = await fetch(itemUrl, {
      cache: "no-store",
      signal: AbortSignal.timeout(2500),
    });
    if (!resp.ok) return "";
    const val = await resp.json();
    return typeof val === "string" ? val.trim() : "";
  } catch {
    return "";
  }
}

async function proxyToBridge(bridgeOrigin, action) {
  const map = {
    status: { path: "/api/status", method: "GET" },
    connect: { path: "/api/connect", method: "POST" },
    play: { path: "/api/play", method: "POST" },
    disconnect: { path: "/api/disconnect", method: "POST" },
    health: { path: "/health", method: "GET" },
  };
  const spec = map[action] || map.status;
  const resp = await fetch(`${bridgeOrigin}${spec.path}`, {
    method: spec.method,
    headers: { Accept: "application/json" },
    signal: AbortSignal.timeout(18000),
  });
  if (!resp.ok) {
    throw new Error(`Bridge returned HTTP ${resp.status}`);
  }
  const data = await resp.json();
  if (data && typeof data === "object") {
    return { ...data, cloud: true, bridge: true };
  }
  return data;
}

function sendJson(res, payload, status = 200) {
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");
  res.status(status).json(payload);
}

module.exports = async function handler(req, res) {
  if (req.method === "OPTIONS") {
    return sendJson(res, { ok: true }, 204);
  }

  const q = req.query || {};
  const body = await readBody(req);
  const action = String(q.action || body.action || "status").toLowerCase();

  const overrideBridge = String(body.bridge ?? q.bridge ?? "").trim();
  const overrideHost = String(body.host ?? q.host ?? "").trim();
  const overridePort = body.port ?? q.port;

  let rawBridge = overrideBridge;
  if (!rawBridge && !overrideHost) {
    rawBridge = String(process.env.BRIDGE_URL || "").trim() || (await readEdgeBridgeUrl());
  }

  const rawHost = overrideHost || String(process.env.TV_HOST || "").trim();
  const rawPort = overridePort ?? process.env.TV_PORT ?? 5555;

  if (action === "health") {
    return sendJson(res, {
      ok: true,
      cloud: true,
      hasKey: Boolean(process.env.ADB_KEY_B64),
      bridgeConfigured: Boolean(validateBridgeUrl(rawBridge)),
      hostConfigured: isValidPublicHost(parseHostPort(rawHost, rawPort).host),
    });
  }

  if (action === "version") {
    const v = await runAdb(["version"], 5000);
    return sendJson(res, {
      ok: v.code === 0,
      version: v.out ? v.out.split(/\r?\n/)[0] : v.err,
    });
  }

  if (rawBridge) {
    const bridgeOrigin = validateBridgeUrl(rawBridge);
    if (!bridgeOrigin) {
      return sendJson(res, {
        phase: "error",
        ok: false,
        cloud: true,
        needsTarget: true,
        message: "Bridge URL must be a public https:// URL (not localhost or a 192.168.x.x IP).",
      });
    }
    try {
      const proxied = await proxyToBridge(bridgeOrigin, action);
      return sendJson(res, proxied);
    } catch (exc) {
      if (action === "status" && !overrideBridge) {
        return sendJson(res, {
          phase: "web",
          cloud: true,
          needsTarget: true,
          bridgeOffline: true,
          message: "TV bridge offline — click the red button to play here, or connect a TV/Bridge URL.",
          detail: String(exc && exc.message ? exc.message : exc),
        });
      }
      return sendJson(res, {
        phase: "error",
        ok: false,
        cloud: true,
        needsTarget: true,
        message: `Could not reach bridge ${bridgeOrigin}. Make sure your tunnel is running.`,
        detail: String(exc && exc.message ? exc.message : exc),
      });
    }
  }

  const { host, port } = parseHostPort(rawHost, rawPort);
  if (!host) {
    if (action === "play") {
      return sendJson(res, {
        ok: false,
        cloud: true,
        needsTarget: true,
        message: "No public TV address or Bridge URL configured.",
      });
    }
    return sendJson(res, {
      phase: "web",
      cloud: true,
      needsTarget: true,
      hasKey: Boolean(process.env.ADB_KEY_B64),
      message: "Cloud ready — click the red button to play here, or connect a public TV / Bridge URL.",
    });
  }

  if (!isValidPublicHost(host)) {
    const msg =
      `${host} is a private home Wi-Fi IP — Vercel cloud cannot reach it directly without router port-forwarding (public IP/DDNS:${port}) or a public Bridge URL (https://...trycloudflare.com).`;
    if (action === "play") {
      return sendJson(res, { ok: false, cloud: true, needsTarget: true, message: msg });
    }
    return sendJson(res, {
      phase: action === "connect" ? "error" : "web",
      cloud: true,
      needsTarget: true,
      message: msg,
    });
  }

  const serial = formatSerial(host, port);

  if (action === "disconnect") {
    await runAdb(["disconnect", serial], 5000);
    return sendJson(res, {
      phase: "idle",
      cloud: true,
      serial: null,
      message: "Disconnected",
    });
  }

  await runAdb(["start-server"], 8000);

  if (action === "status") {
    const dev = await runAdb(["devices", "-l"], 5000);
    const { state, line } = deviceState(dev.out, serial);
    if (state === "device") {
      const model = extractModel(line);
      return sendJson(res, {
        phase: "connected",
        cloud: true,
        serial,
        model: model || null,
        message: `Connected to ${model || serial}.`,
      });
    }
    if (state === "unauthorized") {
      return sendJson(res, {
        phase: "unauthorized",
        cloud: true,
        serial,
        message: 'Allow the debugging request on your TV (tick "Always allow").',
      });
    }
    return sendJson(res, {
      phase: "idle",
      cloud: true,
      serial,
      message: `Ready to connect to ${serial}`,
    });
  }

  if (action === "connect") {
    let dev = await runAdb(["devices", "-l"], 5000);
    let info = deviceState(dev.out, serial);

    if (info.state !== "device") {
      const conn = await runAdb(["connect", serial], 8000);
      const txt = `${conn.out}\n${conn.err}`.toLowerCase();
      dev = await runAdb(["devices", "-l"], 5000);
      info = deviceState(dev.out, serial);

      if (info.state === "unauthorized" || txt.includes("authenticate") || txt.includes("unauthorized")) {
        return sendJson(res, {
          phase: "unauthorized",
          cloud: true,
          serial,
          message: 'Allow the debugging request on your TV (tick "Always allow").',
        });
      }
      if (info.state !== "device") {
        return sendJson(res, {
          phase: "error",
          cloud: true,
          needsTarget: true,
          serial,
          message: `TV not reachable at ${serial}. Verify the TV is on, network debugging is enabled, and port ${port} is forwarded.`,
          detail: `${conn.out}\n${conn.err}`.trim(),
        });
      }
    }

    const model = extractModel(info.line);
    return sendJson(res, {
      phase: "connected",
      cloud: true,
      serial,
      model: model || null,
      message: `Connected to ${model || serial}.`,
    });
  }

  if (action === "play") {
    let dev = await runAdb(["devices", "-l"], 5000);
    let info = deviceState(dev.out, serial);
    if (info.state !== "device") {
      await runAdb(["connect", serial], 8000);
      dev = await runAdb(["devices", "-l"], 5000);
      info = deviceState(dev.out, serial);
      if (info.state !== "device") {
        return sendJson(res, {
          ok: false,
          cloud: true,
          message: `TV is not connected at ${serial}. Click Connect to TV (ADB) first.`,
        });
      }
    }

    const proto = String(req.headers["x-forwarded-proto"] || "https").split(",")[0].trim();
    const reqHost = String(req.headers["x-forwarded-host"] || req.headers.host || "").split(",")[0].trim();
    const videoUrl = `${proto}://${reqHost}/video.mp4`;

    await runAdb(["-s", serial, "shell", "input", "keyevent", "224"], 5000);
    await runAdb(["-s", serial, "shell", "wm", "dismiss-keyguard"], 5000);

    const pkg = await runAdb(["-s", serial, "shell", "pm", "list", "packages"], 8000);
    const packages = pkg.out.toLowerCase();
    const installed = KNOWN_PLAYERS.filter(([p]) => packages.includes(`package:${p}`));

    for (const [pkgName, label] of installed) {
      const r = await runAdb([
        "-s", serial, "shell", "am", "start",
        "-a", "android.intent.action.VIEW",
        "-d", videoUrl,
        "-t", "video/mp4",
        "-p", pkgName,
        "-f", "0x10000000",
      ], 8000);
      if (launchOk(r)) {
        return sendJson(res, {
          ok: true,
          cloud: true,
          message: `Streaming to ${label} on your TV.`,
        });
      }
    }

    const generic = await runAdb([
      "-s", serial, "shell", "am", "start",
      "-a", "android.intent.action.VIEW",
      "-d", videoUrl,
      "-t", "video/mp4",
      "-f", "0x10000000",
    ], 8000);
    if (launchOk(generic)) {
      return sendJson(res, {
        ok: true,
        cloud: true,
        message: "Streaming video on your TV.",
      });
    }

    return sendJson(res, {
      ok: false,
      cloud: true,
      message: "No video player could be opened on the TV. Install VLC on the TV, then try again.",
      detail: `${generic.out}\n${generic.err}`.trim(),
    });
  }

  return sendJson(res, { ok: false, error: "Unknown action" }, 400);
};
