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

  const CLOUD_API_ORIGIN = "https://click-me-adb-caster.vercel.app";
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
  let apiBase = window.location.hostname.endsWith(".github.io") || window.location.protocol === "file:"
    ? CLOUD_API_ORIGIN
    : "";
  let helperFound = false;
  let webMode = false;
  let cloudBackend = apiBase !== "";
  let cloudNeedsTarget = false;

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

  async function fetchWithTimeout(url, options = {}, timeoutMs = 8000) {
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), timeoutMs);
    try {
      return await fetch(url, { ...options, signal: controller.signal });
    } finally {
      window.clearTimeout(timer);
    }
  }

  async function tryStatusAt(base, timeoutMs = 8000) {
    const qs = buildTargetQuery();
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
    cloudBackend = Boolean(state.cloud) || apiBase !== "";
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
      const state = await tryStatusAt(apiBase, 8000);
      helperFound = true;
      renderStatus(state);
      if (state.phase !== "web") {
        schedulePoll(nextPollDelay(state.phase));
      }
    } catch {
      if (!helperFound) {
        enterWebMode("Cloud API unavailable right now — click the red button to play here.");
        return;
      }
      renderStatus({
        phase: "error",
        message: "Cloud API temporarily unreachable. Reload or retry.",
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
    adbStatus.textContent = "Contacting the TV…";
    adbStatus.dataset.phase = "connecting";
    statusDot.className = "status-dot is-connecting";

    try {
      const payload = targetPayload();
      const response = await fetchWithTimeout(
        `${apiBase}/api/connect`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        },
        18000
      );
      if (!response.ok) {
        throw new Error("connect request failed");
      }
      const state = await response.json();
      helperFound = true;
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
        message: "Could not reach the cloud TV API. Check your TV address or Bridge URL.",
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
        message: "The cloud TV API did not respond.",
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
    await fetchStatus();
    if (!webMode && (adbState.phase === "idle" || adbState.phase === "error") && !autoConnectStarted) {
      autoConnectStarted = true;
      connectAdb();
    }
  }

  bootstrap();
})();
