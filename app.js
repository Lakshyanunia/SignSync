const cameraButton = document.querySelector("#cameraButton");
const cameraButtonText = document.querySelector("#cameraButtonText");
const cameraVideo = document.querySelector("#cameraVideo");
const cameraPlaceholder = document.querySelector("#cameraPlaceholder");
const cameraStatus = document.querySelector("#cameraStatus");
const cameraStatusText = document.querySelector("#cameraStatusText");
const previewLabel = document.querySelector("#previewLabel");
const cameraError = document.querySelector("#cameraError");
const micButton = document.querySelector("#micButton");
const micButtonText = document.querySelector("#micButtonText");
const micHint = document.querySelector("#micHint");
const listeningIndicator = document.querySelector("#listeningIndicator");
const translationText = document.querySelector("#translationText");
const replyText = document.querySelector("#replyText");
const spaceButton = document.querySelector("#spaceButton");
const backspaceButton = document.querySelector("#backspaceButton");
const copyButton = document.querySelector("#copyButton");
const speakButton = document.querySelector("#speakButton");
const toast = document.querySelector("#toast");
const modelBadge = document.querySelector("#modelBadge");
const modelBadgeText = document.querySelector("#modelBadgeText");
const recognizerStatus = document.querySelector("#recognizerStatus");
const aiConsent = document.querySelector("#aiConsent");
const signManualDialog = document.querySelector("#manualDialog");
const modeButtons = document.querySelectorAll(".mode-pill");

let cameraStream;
let speechRecognition;
let toastTimeout;
let handLandmarker;
let recognitionTimer;
let scanAbortController;
let recognitionInFlight = false;
let lastScanAt = 0;
let lastDetectTimestamp = 0;
let lastAcceptedSign = "";
let noneStreak = 0;
let hadHandsInFrame = false;
let activeMode = "all";
const scanIntervalMs = 2500;
const gestureFrameDelayMs = 350;

const handModelVersion = "0.10.14";
const handLandmarksUrl = `https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@${handModelVersion}`;
const handLandmarksModuleUrl = `${handLandmarksUrl}/vision_bundle.mjs`;
const deploymentHint = "Open the deployed SignSync HTTPS site and confirm its API functions are deployed.";
const handConnections = [
  [0, 1], [1, 2], [2, 3], [3, 4], [0, 5], [5, 6], [6, 7], [7, 8],
  [5, 9], [9, 10], [10, 11], [11, 12], [9, 13], [13, 14], [14, 15],
  [15, 16], [13, 17], [0, 17], [17, 18], [18, 19], [19, 20],
];

function showToast(message) {
  toast.textContent = message;
  toast.classList.add("is-visible");
  window.clearTimeout(toastTimeout);
  toastTimeout = window.setTimeout(() => toast.classList.remove("is-visible"), 2600);
}

function updateTranslationActions() {
  const hasAnyText = translationText.value.length > 0;
  const hasTranslation = translationText.value.trim().length > 0;
  backspaceButton.disabled = !hasAnyText;
  copyButton.disabled = !hasTranslation;
  speakButton.disabled = !hasTranslation || !("speechSynthesis" in window);
}

function setModelState(message, isReady) {
  modelBadgeText.textContent = message;
  modelBadge.classList.toggle("is-ready", isReady);
}

function setRecognizerStatus(message, isError = false) {
  recognizerStatus.textContent = message;
  recognizerStatus.classList.toggle("is-error", isError);
}

function stopCamera() {
  window.clearTimeout(recognitionTimer);
  recognitionTimer = undefined;
  scanAbortController?.abort();
  scanAbortController = undefined;
  recognitionInFlight = false;
  lastScanAt = 0;
  lastAcceptedSign = "";
  noneStreak = 0;
  hadHandsInFrame = false;
  if (cameraStream) {
    cameraStream.getTracks().forEach((track) => track.stop());
    cameraStream = undefined;
  }
  cameraVideo.srcObject = null;
  const canvas = document.querySelector("#landmarkCanvas");
  canvas.getContext("2d").clearRect(0, 0, canvas.width, canvas.height);
  cameraPlaceholder.hidden = false;
  cameraStatus.classList.remove("is-live");
  cameraStatusText.textContent = "Camera off";
  previewLabel.textContent = "CAMERA PREVIEW";
  cameraButton.classList.remove("is-stop");
  cameraButtonText.textContent = "Start camera";
  setModelState("Gemini loads with camera", false);
  setRecognizerStatus("Agree to image processing, then start the camera to scan.");
}

async function loadHandLandmarker() {
  if (handLandmarker) return handLandmarker;

  const { FilesetResolver, HandLandmarker } = await import(handLandmarksModuleUrl);
  const fileset = await FilesetResolver.forVisionTasks(`${handLandmarksUrl}/wasm`);
  handLandmarker = await HandLandmarker.createFromOptions(fileset, {
    baseOptions: {
      modelAssetPath: "https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task",
      delegate: "CPU",
    },
    runningMode: "VIDEO",
    numHands: 2,
  });
  return handLandmarker;
}

async function checkBackend() {
  let response;
  try {
    response = await fetch("./api/health", { cache: "no-store" });
  } catch {
    throw new Error(`Could not reach the SignSync API. ${deploymentHint}`);
  }
  if (response.status === 404) {
    throw new Error(`The SignSync API routes are missing from this deployment. ${deploymentHint}`);
  }
  if (!response.ok) throw new Error(`The backend returned HTTP ${response.status}.`);
  let health;
  try {
    health = await response.json();
  } catch {
    throw new Error(`The SignSync API returned invalid health data. ${deploymentHint}`);
  }
  if (!health.configured) {
    throw new Error("Gemini is not configured. Add GEMINI_API_KEY to the Vercel project's environment variables, then redeploy.");
  }
}

function drawLandmarks(hands) {
  const canvas = document.querySelector("#landmarkCanvas");
  const context = canvas.getContext("2d");
  const bounds = cameraVideo.getBoundingClientRect();
  const pixelRatio = window.devicePixelRatio || 1;
  if (canvas.width !== Math.round(bounds.width * pixelRatio) || canvas.height !== Math.round(bounds.height * pixelRatio)) {
    canvas.width = Math.round(bounds.width * pixelRatio);
    canvas.height = Math.round(bounds.height * pixelRatio);
  }
  context.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0);
  context.clearRect(0, 0, bounds.width, bounds.height);
  if (!hands.length) return;

  context.strokeStyle = "rgba(211, 239, 156, .8)";
  context.lineWidth = 2;
  for (const landmarks of hands) {
    for (const [start, end] of handConnections) {
      context.beginPath();
      context.moveTo((1 - landmarks[start].x) * bounds.width, landmarks[start].y * bounds.height);
      context.lineTo((1 - landmarks[end].x) * bounds.width, landmarks[end].y * bounds.height);
      context.stroke();
    }
    context.fillStyle = "#d3ef9c";
    for (const point of landmarks) {
      context.beginPath();
      context.arc((1 - point.x) * bounds.width, point.y * bounds.height, 3, 0, Math.PI * 2);
      context.fill();
    }
  }
}

function appendRecognizedSign(kind, text, reason) {
  const current = translationText.value;
  if (kind === "WORD") {
    const prefix = current.length > 0 && !/\s$/.test(current) ? " " : "";
    translationText.value = `${current}${prefix}${text} `;
  } else {
    translationText.value = `${current}${text}`;
  }
  translationText.dispatchEvent(new Event("input", { bubbles: true }));
  const label = kind === "WORD" ? "word" : kind === "NUMBER" ? "number" : "letter";
  const detail = reason ? ` (${reason})` : "";
  setRecognizerStatus(`Recognized ${label} "${text}"${detail}. Show the next sign, or lower your hands to repeat.`);
}

function createHandSnapshot(hands) {
  const sourceWidth = cameraVideo.videoWidth;
  const sourceHeight = cameraVideo.videoHeight;
  if (!sourceWidth || !sourceHeight) return undefined;

  const points = hands.flat();
  const minX = Math.min(...points.map((point) => point.x)) * sourceWidth;
  const maxX = Math.max(...points.map((point) => point.x)) * sourceWidth;
  const minY = Math.min(...points.map((point) => point.y)) * sourceHeight;
  const maxY = Math.max(...points.map((point) => point.y)) * sourceHeight;
  const handWidth = maxX - minX;
  const handHeight = maxY - minY;
  const rawSpan = Math.max(handWidth, handHeight);
  if (!Number.isFinite(rawSpan) || rawSpan < 20) return undefined;

  const size = Math.min(
    sourceWidth,
    sourceHeight,
    Math.max(160, rawSpan * 1.6)
  );
  const centerX = (minX + maxX) / 2;
  const centerY = (minY + maxY) / 2;
  const sourceX = Math.max(0, Math.min(sourceWidth - size, centerX - size / 2));
  const sourceY = Math.max(0, Math.min(sourceHeight - size, centerY - size / 2));
  const canvas = document.createElement("canvas");
  canvas.width = 512;
  canvas.height = 512;
  const context = canvas.getContext("2d");
  context.fillStyle = "#fff";
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.drawImage(cameraVideo, sourceX, sourceY, size, size, 0, 0, 512, 512);
  return canvas.toDataURL("image/jpeg", 0.78);
}

function captureWideSnapshot() {
  const sourceWidth = cameraVideo.videoWidth;
  const sourceHeight = cameraVideo.videoHeight;
  if (!sourceWidth || !sourceHeight) return undefined;

  const targetWidth = 480;
  const targetHeight = Math.max(240, Math.round((sourceHeight / sourceWidth) * targetWidth));
  const canvas = document.createElement("canvas");
  canvas.width = targetWidth;
  canvas.height = targetHeight;
  const context = canvas.getContext("2d");
  context.drawImage(cameraVideo, 0, 0, sourceWidth, sourceHeight, 0, 0, targetWidth, targetHeight);
  return canvas.toDataURL("image/jpeg", 0.72);
}

function waitAbortable(ms, signal) {
  return new Promise((resolve) => {
    if (signal.aborted) {
      resolve(false);
      return;
    }
    const timer = window.setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve(true);
    }, ms);
    const onAbort = () => {
      window.clearTimeout(timer);
      resolve(false);
    };
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

async function recognizeHandSnapshot(initialHandCrop, initialWideFrame) {
  if (recognitionInFlight || !cameraStream) return;
  recognitionInFlight = true;
  const controller = new AbortController();
  scanAbortController = controller;
  const timeout = window.setTimeout(() => controller.abort(), 30000);
  setRecognizerStatus("Capturing sign gesture and reading with Gemini…");

  try {
    const images = [initialHandCrop];
    if (initialWideFrame) images.push(initialWideFrame);

    const continued = await waitAbortable(gestureFrameDelayMs, controller.signal);
    if (!continued || !cameraStream) return;

    const followUpWideFrame = captureWideSnapshot();
    if (followUpWideFrame) images.push(followUpWideFrame);

    const response = await fetch("./api/recognize", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ images, mode: activeMode }),
      signal: controller.signal,
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || `Recognition failed (HTTP ${response.status}).`);
    if (!cameraStream) return;

    const kind = result.kind;
    const text = result.text;
    if (kind === "NONE" || !text || text === "NONE") {
      noneStreak += 1;
      if (noneStreak >= 2) {
        lastAcceptedSign = "";
      }
      const hint = result.reason ? ` (${result.reason})` : "";
      setRecognizerStatus(`No clear sign detected${hint}. Hold steady or sign clearly in good lighting.`);
      return;
    }

    if (!["WORD", "NUMBER", "LETTER"].includes(kind) || typeof text !== "string") {
      throw new Error("The backend returned an invalid sign prediction.");
    }

    noneStreak = 0;
    const signKey = `${kind}:${text}`;
    if (signKey !== lastAcceptedSign) {
      lastAcceptedSign = signKey;
      appendRecognizedSign(kind, text, result.reason);
    } else {
      setRecognizerStatus(`Holding "${text}". Sign something new or lower your hands to repeat it.`);
    }
  } catch (error) {
    if (error.name === "AbortError" && scanAbortController !== controller) return;
    setRecognizerStatus(`AI scan failed: ${error.message || "check the backend and try again."}`, true);
  } finally {
    window.clearTimeout(timeout);
    if (scanAbortController === controller) {
      scanAbortController = undefined;
      recognitionInFlight = false;
    }
  }
}

function recognizeFrame() {
  if (!cameraStream || !handLandmarker) return;

  if (cameraVideo.readyState < 2 || !cameraVideo.videoWidth || !cameraVideo.videoHeight) {
    recognitionTimer = window.setTimeout(recognizeFrame, 120);
    return;
  }

  try {
    const nowMs = Math.max(performance.now(), lastDetectTimestamp + 1);
    lastDetectTimestamp = nowMs;
    const result = handLandmarker.detectForVideo(cameraVideo, nowMs);
    const hands = (result.landmarks || [])
      .slice(0, 2)
      .sort((first, second) => first[0].x - second[0].x);
    drawLandmarks(hands);

    if (!hands.length) {
      hadHandsInFrame = false;
      lastAcceptedSign = "";
      noneStreak = 0;
      if (!recognitionInFlight) {
        setRecognizerStatus("Show a hand sign (word, number, or letter) to scan.");
      }
    } else {
      const now = Date.now();
      if (!hadHandsInFrame) {
        hadHandsInFrame = true;
        lastScanAt = Math.max(lastScanAt, now - scanIntervalMs + 600);
      }
      if (!recognitionInFlight && now - lastScanAt >= scanIntervalMs) {
        const handCrop = createHandSnapshot(hands);
        const wideFrame = captureWideSnapshot();
        if (handCrop) {
          lastScanAt = now;
          void recognizeHandSnapshot(handCrop, wideFrame);
        } else {
          setRecognizerStatus("Could not crop the hand. Move it fully into the camera frame.", true);
        }
      }
    }
  } catch (error) {
    window.clearTimeout(recognitionTimer);
    recognitionTimer = undefined;
    setModelState("Recognition paused", false);
    setRecognizerStatus(`Sign recognition stopped: ${error.message || "an unexpected error occurred."}`, true);
    return;
  }

  recognitionTimer = window.setTimeout(recognizeFrame, 120);
}

modeButtons.forEach((button) => {
  button.addEventListener("click", () => {
    activeMode = button.dataset.mode || "all";
    modeButtons.forEach((item) => {
      const isActive = item === button;
      item.classList.toggle("is-active", isActive);
      item.setAttribute("aria-pressed", String(isActive));
    });
    lastAcceptedSign = "";
    noneStreak = 0;
    if (cameraStream) {
      setRecognizerStatus(`Switched mode to "${button.textContent.trim()}". Show a sign to scan.`);
    }
  });
});

cameraButton.addEventListener("click", async () => {
  if (cameraStream) {
    stopCamera();
    return;
  }

  cameraError.hidden = true;
  if (window.location.protocol === "file:") {
    cameraError.textContent = "Camera access requires HTTPS. Open SignSync from its Vercel deployment URL, not this local file.";
    cameraError.hidden = false;
    return;
  }
  if (!aiConsent.checked) {
    setRecognizerStatus("Check the consent box before sending cropped hand images to Gemini.", true);
    aiConsent.focus();
    return;
  }
  if (!navigator.mediaDevices?.getUserMedia) {
    cameraError.textContent = window.isSecureContext
      ? "Camera access is unavailable in this browser."
      : "Camera access requires HTTPS. Open SignSync from its Vercel deployment URL.";
    cameraError.hidden = false;
    return;
  }

  cameraButton.disabled = true;
  cameraButtonText.textContent = "Connecting…";
  try {
    setModelState("Connecting to Gemini…", false);
    setRecognizerStatus("Checking the backend and Gemini configuration…");
    await checkBackend();
    cameraStream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: { facingMode: "user", width: { ideal: 640 }, height: { ideal: 480 } },
    });
    cameraVideo.srcObject = cameraStream;
    await cameraVideo.play();
    cameraPlaceholder.hidden = true;
    cameraStatus.classList.add("is-live");
    cameraStatusText.textContent = "Camera live";
    previewLabel.textContent = "LIVE PREVIEW";
    cameraButton.classList.add("is-stop");
    cameraButtonText.textContent = "Loading hand tracker…";
    cameraStream.getVideoTracks()[0]?.addEventListener("ended", stopCamera, { once: true });

    setModelState("Loading hand tracker…", false);
    setRecognizerStatus("Loading the on-device hand tracker…");
    try {
      const loadedHandLandmarker = await loadHandLandmarker();
      if (!cameraStream) return;
      handLandmarker = loadedHandLandmarker;
      setModelState("Gemini API ready", true);
      setRecognizerStatus("Ready. Show a word, number, or alphabet hand sign to scan.");
      cameraButtonText.textContent = "Stop camera";
      recognizeFrame();
    } catch (error) {
      setModelState("AI unavailable", false);
      setRecognizerStatus(`Could not start the sign reader: ${error.message}`, true);
      cameraError.textContent = error.message || "The sign reader could not be started.";
      cameraError.hidden = false;
      cameraButtonText.textContent = "Stop camera";
    }
  } catch (error) {
    if (cameraStream) stopCamera();
    const message = error.name === "NotAllowedError"
      ? "Camera permission was blocked. Allow access in your browser settings and try again."
      : error.name === "NotFoundError"
        ? "No camera was found. Connect a camera and try again."
        : error.message || "The camera could not be started. Check that it is available and try again.";
    cameraError.textContent = message;
    cameraError.hidden = false;
    setRecognizerStatus(message, true);
    setModelState("Gemini unavailable", false);
    cameraButtonText.textContent = "Start camera";
  } finally {
    cameraButton.disabled = false;
  }
});

function setListeningState(listening) {
  micButton.classList.toggle("is-listening", listening);
  micButton.setAttribute("aria-pressed", String(listening));
  micButtonText.textContent = listening ? "Stop listening" : "Start listening";
  micHint.textContent = listening ? "Listening via your browser…" : "Speech uses browser services; type replies anytime.";
  listeningIndicator.hidden = !listening;
}

function createSpeechRecognition() {
  const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SpeechRecognition) return undefined;
  const instance = new SpeechRecognition();
  instance.lang = "en-US";
  instance.continuous = true;
  instance.interimResults = true;
  instance.onresult = (event) => {
    let transcript = "";
    for (let index = 0; index < event.results.length; index += 1) {
      transcript += event.results[index][0].transcript;
    }
    replyText.value = transcript.trim();
  };
  instance.onerror = (event) => {
    setListeningState(false);
    if (event.error === "not-allowed" || event.error === "service-not-allowed") {
      micHint.textContent = "Microphone access was blocked. Allow microphone access for this site in Chrome settings, then try again.";
    } else if (event.error === "audio-capture") {
      micHint.textContent = "No microphone is available. Connect or enable a microphone, then try again.";
    } else if (event.error === "network") {
      micHint.textContent = "Speech recognition could not connect. Check your internet connection and try again.";
    } else if (event.error !== "no-speech" && event.error !== "aborted") {
      micHint.textContent = `Speech recognition failed (${event.error}). Check microphone permission and try again.`;
    }
  };
  instance.onend = () => {
    if (micButton.getAttribute("aria-pressed") === "true") setListeningState(false);
  };
  return instance;
}

micButton.addEventListener("click", () => {
  if (micButton.getAttribute("aria-pressed") === "true") {
    speechRecognition?.stop();
    setListeningState(false);
    return;
  }
  if (window.location.protocol === "file:" || !window.isSecureContext) {
    micHint.textContent = "Microphone access requires HTTPS. Open SignSync from its Vercel deployment URL.";
    return;
  }
  speechRecognition = createSpeechRecognition();
  if (!speechRecognition) {
    micHint.textContent = "Speech recognition is not supported in this browser. You can type the reply instead.";
    return;
  }
  try {
    speechRecognition.start();
    setListeningState(true);
  } catch (error) {
    micHint.textContent = `Could not start listening${error.message ? `: ${error.message}` : ". Check microphone permission and try again."}`;
  }
});

translationText.addEventListener("input", updateTranslationActions);

spaceButton.addEventListener("click", () => {
  translationText.value += " ";
  translationText.dispatchEvent(new Event("input", { bubbles: true }));
});

backspaceButton.addEventListener("click", () => {
  if (!translationText.value.length) return;
  translationText.value = translationText.value.slice(0, -1);
  lastAcceptedSign = "";
  translationText.dispatchEvent(new Event("input", { bubbles: true }));
});

copyButton.addEventListener("click", async () => {
  try {
    await navigator.clipboard.writeText(translationText.value.trim());
    showToast("Translation copied to clipboard.");
  } catch {
    translationText.focus();
    translationText.select();
    showToast("Select and copy the translation from the text field.");
  }
});

speakButton.addEventListener("click", () => {
  if (!translationText.value.trim() || !("speechSynthesis" in window)) return;
  window.speechSynthesis.cancel();
  window.speechSynthesis.speak(new SpeechSynthesisUtterance(translationText.value.trim()));
});

document.querySelector("#clearButton").addEventListener("click", () => {
  translationText.value = "";
  replyText.value = "";
  lastAcceptedSign = "";
  noneStreak = 0;
  updateTranslationActions();
  showToast("Conversation cleared.");
});

document.querySelectorAll("#manualButton, .help-button").forEach((button) => {
  button.addEventListener("click", () => signManualDialog.showModal());
});
document.querySelector("#closeManualButton").addEventListener("click", () => signManualDialog.close());
signManualDialog.addEventListener("click", (event) => {
  if (event.target === signManualDialog) signManualDialog.close();
});

window.addEventListener("pagehide", () => {
  stopCamera();
  speechRecognition?.stop();
  window.speechSynthesis?.cancel();
});

updateTranslationActions();

if (window.location.protocol === "file:") {
  cameraError.textContent = "Camera access requires HTTPS. Open SignSync from its Vercel deployment URL.";
  cameraError.hidden = false;
  micHint.textContent = "Speech recognition requires HTTPS. Open SignSync from its Vercel deployment URL.";
}
