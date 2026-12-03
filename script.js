(() => {
  "use strict";

  const stage = document.getElementById("stage");
  const playButton = document.getElementById("play-button");
  const adbButton = document.getElementById("adb-button");
  const adbButtonLabel = document.getElementById("adb-button-label");
  const adbStatus = document.getElementById("adb-status");
  const statusDot = document.getElementById("status-dot");
  const previewLink = document.getElementById("preview-link");

  const cloudPanel = document.getElementById("cloud-panel");
  const cloudTargetInput = document.getElementById("cloud-target");
  const cloudClearBtn = document.getElementById("cloud-clear");

  const player = document.getElementById("player");
  const videoFrame = document.getElementById("video-frame");
  const video = document.getElementById("video");
  const videoStatus = document.getElementById("video-status");

  const tvScreen = document.getElementById("tv-screen");
  const tvTitle = document.getElementById("tv-title");
  const tvMessage = document.getElementById("tv-message");
  const tvBack = document.getElementById("tv-back");
  const tvPreview = document.getElementById("tv-preview");

  const TARGET_STORAGE_KEY = "click_me_cloud_target";

  const PHASE_LABELS = {
    idle: "Connect to ADB",
    connecting: "Connecting…",
    unauthorized: "Waiting for permission…",
    connected: "ADB connected",
    error: "Retry connection",
    web: "Connect to TV (ADB)",
  };

  let adbState = { phase: "idle", message: "Not connected" };
  let pollTimer = 0;
  let loadingTimer = 0;
  let casting = false;
  let playerOpen = false;
  let autoPlayPending = true;
  let autoConnectStarted = false;
  let tvHideTimer = 0;
  let apiBase = "";
  let helperFound = false;
  let webMode = false;
  let cloudBackend = false;
  let cloudNeedsTarget = false;

  function isGitHubPagesHost() {
    const host = window.location.hostname;
    return window.location.protocol === "file:" || host.endsWith(".github.io");
  }

  function getSavedTarget() {
    try {
      return (window.localStorage.getItem(TARGET_STORAGE_KEY) || "").trim();
    } catch {
      return "";
    }
  }

  function setSavedTarget(value) {
    try {
      const trimmed = String(value || "").trim();
      if (trimmed) {
        window.localStorage.setItem(TARGET_STORAGE_KEY, trimmed);
      } else {
        window.localStorage.removeItem(TARGET_STORAGE_KEY);
      }
    } catch {
      // ignore storage errors
    }
  }

  function targetPayload() {
    if (!cloudBackend) return {};
    const raw = getSavedTarget();
    if (!raw) return {};
    if (/^https?:\/\//i.test(raw)) {
      return { bridge: raw };
    }
    return { host: raw };
  }

  function buildTargetQuery() {
    const payload = targetPayload();
    const params = new URLSearchParams();
    if (payload.bridge) params.set("bridge", payload.bridge);
    if (payload.host) params.set("host", payload.host);
    const qs = params.toString();
    return qs ? `?${qs}` : "";
  }

  async function fetchWithTimeout(url, options = {}, timeoutMs = 5000) {
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), timeoutMs);
    try {
      return await fetch(url, { ...options, signal: controller.signal });
    } finally {
      window.clearTimeout(timer);
    }
  }

  async function tryStatusAt(base, timeoutMs = 5000) {
    const qs = base === "" && !isGitHubPagesHost() ? buildTargetQuery() : "";
    const response = await fetchWithTimeout(`${base}/api/status${qs}`, { cache: "no-store" }, timeoutMs);
    if (!response.ok) {
      throw new Error("status request failed");
    }
    const contentType = response.headers.get("content-type") || "";
    if (!contentType.includes("application/json")) {
      throw new Error("non-json response");
    }
    const state = await response.json();
    if (!state || typeof state.phase !== "string") {
      throw new Error("invalid status payload");
    }
    return state;
  }

  async function findFirstReachable(bases, timeoutMs) {
    const results = await Promise.allSettled(
      bases.map((base) => tryStatusAt(base, timeoutMs).then((state) => ({ base, state })))
    );
    for (const res of results) {
      if (res.status === "fulfilled") {
        return res.value;
      }
    }
    return null;
  }

  async function detectHelper(includeLocalhost = false, timeoutMs = 6000, checkFallbacks = false) {
    if (!isGitHubPagesHost()) {
      try {
        const state = await tryStatusAt("", timeoutMs);
        apiBase = "";
        helperFound = true;
        cloudBackend = Boolean(state.cloud);
        cloudNeedsTarget = Boolean(state.needsTarget);
        return state;
      } catch {
        // Static host without /api/status
      }
    }

    if (includeLocalhost && isGitHubPagesHost() && window.location.origin !== "http://127.0.0.1:8000") {
      try {
        const state = await tryStatusAt("http://127.0.0.1:8000", timeoutMs);
        apiBase = "http://127.0.0.1:8000";
        helperFound = true;
        cloudBackend = false;
        cloudNeedsTarget = false;
        return state;
      } catch {
        // Port 8000 unreachable
      }

      if (checkFallbacks) {
        const fallback = await findFirstReachable(
          ["http://127.0.0.1:8001", "http://127.0.0.1:8002"],
          2500
        );
        if (fallback) {
          apiBase = fallback.base;
          helperFound = true;
          cloudBackend = false;
          cloudNeedsTarget = false;
          return fallback.state;
        }
      }
    }
    return null;
  }

  function enterWebMode(customMessage) {
    window.clearTimeout(pollTimer);
    webMode = true;
    autoPlayPending = false;
    adbState = {
      phase: "web",
      message: customMessage || "Ready — click the red button to play here.",
    };
    statusDot.className = "status-dot is-web";
    adbButton.disabled = false;
    adbButton.classList.remove("is-busy");
    adbButtonLabel.textContent = PHASE_LABELS.web;
    adbStatus.textContent = adbState.message;
    adbStatus.dataset.phase = "web";
    previewLink.hidden = true;

    playButton.classList.remove("is-locked");
    playButton.setAttribute("aria-disabled", "false");
    playButton.title = "Click to play video";
  }

  function renderStatus(state) {
    cloudBackend = Boolean(state.cloud);
    cloudNeedsTarget = Boolean(state.needsTarget);

    if (state.phase === "web") {
      enterWebMode(state.message);
      return;
    }

    webMode = false;
    previewLink.hidden = false;
    adbState = state;
    const phase = state.phase || "idle";
    const connected = phase === "connected";

    statusDot.className = "status-dot is-" + phase;
    adbButtonLabel.textContent = PHASE_LABELS[phase] || PHASE_LABELS.idle;
    adbStatus.textContent = state.message || "";
    adbStatus.dataset.phase = phase;

    adbButton.disabled = phase === "connecting" || phase === "unauthorized";
    adbButton.classList.toggle("is-busy", phase === "connecting" || phase === "unauthorized");

    playButton.classList.toggle("is-locked", !connected);
    playButton.setAttribute("aria-disabled", connected ? "false" : "true");
    playButton.title = connected ? "Play on TV" : "Connect to ADB first";

    if (connected) {
      cloudPanel.hidden = true;
    }

    maybeAutoPlay();
  }

  function maybeAutoPlay() {
    if (!autoPlayPending || casting || playerOpen || webMode) {
      return;
    }
    if (adbState.phase !== "connected" || tvScreen.classList.contains("is-open")) {
      return;
    }

    autoPlayPending = false;
    window.setTimeout(() => {
      if (adbState.phase === "connected" && !casting && !playerOpen && !webMode) {
        playOnTv(true);
      }
    }, 600);
  }

  function schedulePoll(ms) {
    window.clearTimeout(pollTimer);
    pollTimer = window.setTimeout(fetchStatus, ms);
  }

  function nextPollDelay(phase) {
    return phase === "connecting" || phase === "unauthorized" ? 1200 : 6000;
  }

  async function fetchStatus() {
    try {
      const state = await tryStatusAt(apiBase, 6000);
      helperFound = true;
      renderStatus(state);
      if (state.phase !== "web") {
        schedulePoll(nextPollDelay(state.phase));
      }
    } catch {
      if (!helperFound) {
        enterWebMode();
        return;
      }
      renderStatus({
        phase: "error",
        message: cloudBackend
          ? "Could not reach Vercel ADB API. Reload to retry."
          : "Helper not running. Start Click Me ADB Caster from the Start menu, then reload.",
      });
      schedulePoll(6000);
    }
  }

  function toggleCloudPanel(forceOpen) {
    const show = typeof forceOpen === "boolean" ? forceOpen : cloudPanel.hidden;
    cloudPanel.hidden = !show;
    if (show) {
      cloudTargetInput.value = getSavedTarget();
      cloudTargetInput.focus();
    }
  }

  async function connectAdb() {
    if (adbState.phase === "connecting" || adbState.phase === "unauthorized") {
      if (helperFound) {
        schedulePoll(1200);
      }
      return;
    }

    if (cloudBackend && cloudNeedsTarget && !getSavedTarget()) {
      toggleCloudPanel(true);
      return;
    }

    adbButton.disabled = true;
    adbButtonLabel.textContent = "Connecting…";
    adbStatus.textContent = helperFound ? "Contacting the TV…" : "Looking for local ADB helper…";
    adbStatus.dataset.phase = "connecting";
    statusDot.className = "status-dot is-connecting";

    if (!helperFound) {
      const detected = await detectHelper(true, 10000, true);
      if (!detected) {
        enterWebMode(
          isGitHubPagesHost()
            ? "Local ADB helper not reached on 127.0.0.1:8000. Allow Local Network access if prompted and make sure Click Me ADB Caster is running, or click the red button to play here."
            : "Ready — click the red button to play here."
        );
        return;
      }
      autoPlayPending = false;
      renderStatus(detected);
      if (detected.phase === "web") {
        if (cloudNeedsTarget) toggleCloudPanel(true);
        return;
      }
      if (detected.phase === "connected" || detected.phase === "connecting" || detected.phase === "unauthorized") {
        schedulePoll(nextPollDelay(detected.phase));
        return;
      }
    }

    adbStatus.textContent = "Contacting the TV…";

    try {
      const payload = targetPayload();
      const response = await fetchWithTimeout(
        `${apiBase}/api/connect`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        },
        15000
      );
      if (!response.ok) {
        throw new Error("connect request failed");
      }
      const state = await response.json();
      renderStatus(state);
      if (state.phase === "error" && state.needsTarget) {
        toggleCloudPanel(true);
      }
      if (state.phase !== "web") {
        schedulePoll(nextPollDelay(state.phase));
      }
    } catch {
      renderStatus({
        phase: "error",
        message: cloudBackend
          ? "Could not connect through Vercel ADB API. Check your TV address or Bridge URL."
          : "Could not reach the local helper. Start Click Me ADB Caster, then reload.",
      });
      if (cloudBackend) toggleCloudPanel(true);
      schedulePoll(6000);
    }
  }

  function showTvScreen({ title, message, isError = false, isBusy = false }) {
    if (tvHideTimer) {
      window.clearTimeout(tvHideTimer);
      tvHideTimer = 0;
    }
    tvTitle.textContent = title;
    tvMessage.textContent = message;
    tvScreen.classList.toggle("is-error", isError);
    tvScreen.classList.toggle("is-busy", isBusy);
    tvScreen.classList.add("is-open");
    tvScreen.setAttribute("aria-hidden", "false");
    tvBack.disabled = isBusy;
    tvPreview.hidden = !isError;
    if (!isBusy) {
      window.setTimeout(() => tvBack.focus({ preventScroll: true }), 120);
    }
  }

  function hideTvScreen() {
    if (tvBack.disabled) {
      return;
    }
    if (tvHideTimer) {
      window.clearTimeout(tvHideTimer);
      tvHideTimer = 0;
    }
    autoPlayPending = false;
    tvScreen.classList.remove("is-open", "is-error", "is-busy");
    tvScreen.setAttribute("aria-hidden", "true");
    playButton.focus({ preventScroll: true });
  }

  async function playOnTv(fromAuto = false) {
    if (casting) {
      return;
    }

    if (webMode) {
      openLocalPlayer();
      return;
    }

    if (adbState.phase !== "connected") {
      adbStatus.textContent = "Connect to ADB first, then press the red button.";
      adbStatus.dataset.phase = "error";
      adbButton.classList.add("needs-attention");
      window.setTimeout(() => adbButton.classList.remove("needs-attention"), 1000);
      return;
    }

    autoPlayPending = false;
    casting = true;
    showTvScreen({
      title: "Sending video to your TV…",
      message: "This can take a few seconds. Keep the TV on and do not close this page.",
      isBusy: true,
    });

    try {
      const payload = targetPayload();
      const response = await fetchWithTimeout(
        `${apiBase}/api/play`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        },
        25000
      );
      const result = await response.json();
      if (result.ok) {
        showTvScreen({
          title: "Playing on TV",
          message: result.message || "The video is playing on your TV.",
        });
        if (fromAuto) {
          tvHideTimer = window.setTimeout(() => {
            tvHideTimer = 0;
            if (!tvBack.disabled && tvScreen.classList.contains("is-open")) {
              hideTvScreen();
            }
          }, 4000);
        }
      } else {
        showTvScreen({
          title: "Couldn't play on TV",
          message: result.message || "Unknown error.",
          isError: true,
        });
      }
    } catch {
      showTvScreen({
        title: "Couldn't play on TV",
        message: cloudBackend
          ? "The Vercel ADB API did not respond."
          : "The local helper did not respond. Make sure Click Me ADB Caster is running on this PC.",
        isError: true,
      });
    }

    casting = false;
  }

  function setVideoStatus(message) {
    if (message) {
      videoStatus.textContent = message;
      videoFrame.classList.add("has-status");
    } else {
      videoStatus.textContent = "";
      videoFrame.classList.remove("has-status");
    }
  }

  function clearLoadingTimer() {
    if (loadingTimer) {
      window.clearTimeout(loadingTimer);
      loadingTimer = 0;
    }
  }

  function showVideoError() {
    clearLoadingTimer();
    setVideoStatus(
      "Could not load video.mp4. Make sure the file is next to index.html and reload the page. Press Esc to go back."
    );
  }

  function openLocalPlayer() {
    if (playerOpen) {
      return;
    }

    autoPlayPending = false;
    hideTvScreen();
    playerOpen = true;
    stage.classList.add("is-playing");
    player.classList.add("is-open");
    player.setAttribute("aria-hidden", "false");
    setVideoStatus("Loading video…");

    video.src = "video.mp4";
    video.load();

    const playback = video.play();
    if (playback) {
      playback.catch((error) => {
        if (error.name === "NotAllowedError") {
          clearLoadingTimer();
          setVideoStatus("");
        } else if (!video.error) {
          showVideoError();
        }
      });
    }

    clearLoadingTimer();
    loadingTimer = window.setTimeout(() => {
      if (video.readyState < 2) {
        showVideoError();
      }
    }, 12000);

    window.setTimeout(() => {
      video.focus({ preventScroll: true });
    }, 350);
  }

  function closeLocalPlayer() {
    if (!playerOpen) {
      return;
    }

    playerOpen = false;
    clearLoadingTimer();
    stage.classList.remove("is-playing");
    player.classList.remove("is-open");
    player.setAttribute("aria-hidden", "true");
    setVideoStatus("");

    video.pause();
    video.removeAttribute("src");
    video.load();

    window.setTimeout(() => {
      if (!playerOpen) {
        (webMode ? playButton : previewLink).focus({ preventScroll: true });
      }
    }, 320);
  }

  cloudPanel.addEventListener("submit", async (event) => {
    event.preventDefault();
    const val = cloudTargetInput.value.trim();
    setSavedTarget(val);
    cloudNeedsTarget = !val;
    if (!val) {
      cloudPanel.hidden = true;
      await fetchStatus();
      return;
    }
    adbState = { phase: "idle", message: "Connecting…" };
    await connectAdb();
  });

  cloudClearBtn.addEventListener("click", () => {
    cloudPanel.hidden = true;
  });

  playButton.addEventListener("click", () => playOnTv(false));
  adbButton.addEventListener("click", connectAdb);
  previewLink.addEventListener("click", openLocalPlayer);
  tvBack.addEventListener("click", hideTvScreen);
  tvPreview.addEventListener("click", openLocalPlayer);

  video.addEventListener("playing", () => {
    clearLoadingTimer();
    setVideoStatus("");
  });

  video.addEventListener("canplay", () => {
    clearLoadingTimer();
    setVideoStatus("");
  });

  video.addEventListener("error", () => {
    if (playerOpen) {
      showVideoError();
    }
  });

  player.addEventListener("click", (event) => {
    if (event.target === player) {
      closeLocalPlayer();
    }
  });

  document.addEventListener("keydown", (event) => {
    if (event.key !== "Escape") {
      return;
    }
    if (playerOpen) {
      closeLocalPlayer();
    } else if (tvScreen.classList.contains("is-open") && !casting) {
      hideTvScreen();
    }
  });

  async function bootstrap() {
    if (isGitHubPagesHost()) {
      adbStatus.textContent = "Looking for the local helper…";
      adbStatus.dataset.phase = "connecting";
      const detected = await detectHelper(true, 6000, false);
      if (detected) {
        renderStatus(detected);
        schedulePoll(nextPollDelay(detected.phase));
        if ((detected.phase === "idle" || detected.phase === "error") && !autoConnectStarted) {
          autoConnectStarted = true;
          connectAdb();
        }
        return;
      }
      enterWebMode("Ready — click the red button to play here.");
      return;
    }

    await fetchStatus();
    if (!webMode && (adbState.phase === "idle" || adbState.phase === "error") && !autoConnectStarted) {
      autoConnectStarted = true;
      connectAdb();
    }
  }

  bootstrap();
})();
