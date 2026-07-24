const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
const statusElement = document.getElementById("status");
const liveElement = document.getElementById("live");
const micIcon = document.getElementById("micIcon");
const setupButton = document.getElementById("setupButton");
const retryButton = document.getElementById("retryButton");
const stopButton = document.getElementById("stopButton");
const settingsButton = document.getElementById("settingsButton");

let recognition = null;
let mediaStream = null;
let audioTrack = null;
let keepListening = false;
let starting = false;
let activeTab = null;
let recognitionStarted = false;
let port = chrome.runtime.connect({ name: "bangla-voice-popup" });

setupButton.addEventListener("click", openSetupPage);
retryButton.addEventListener("click", () => startWithExistingPermission());
stopButton.addEventListener("click", stopRecognition);
settingsButton.addEventListener("click", () => {
  chrome.tabs.create({ url: "chrome://settings/content/microphone" });
});

window.addEventListener("pagehide", cleanup);
window.addEventListener("beforeunload", cleanup);

init().catch((error) => showError(error?.message || String(error)));

async function init() {
  if (!SpeechRecognition) {
    showError("এই browser-এ Web Speech Recognition পাওয়া যায়নি। Google Chrome ব্যবহার করুন।", false);
    return;
  }

  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  activeTab = tab;

  setStatus("Selected input পরীক্ষা করা হচ্ছে…", "starting");
  const prepared = await chrome.runtime.sendMessage({
    type: "PREPARE_TARGET",
    tab: tab ? { id: tab.id, url: tab.url, windowId: tab.windowId } : null
  });

  if (!prepared?.ok) {
    showError(prepared?.error || "Selected input পাওয়া যায়নি।", false);
    return;
  }

  const state = await microphonePermissionState();
  if (state === "granted") {
    await startWithExistingPermission();
    return;
  }

  showPermissionSetup(state === "denied");
}

async function startWithExistingPermission() {
  if (starting || keepListening) return;
  starting = true;
  hideButtons();
  setStatus("Microphone চালু হচ্ছে…", "starting");

  try {
    mediaStream = await withTimeout(
      navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true
        }
      }),
      10000,
      "Microphone শুরু হতে সময় বেশি লাগছে। Microphone setup আবার করুন।"
    );

    audioTrack = mediaStream.getAudioTracks()[0] || null;
    if (!audioTrack) throw new Error("Microphone audio track পাওয়া যায়নি।");

    audioTrack.addEventListener("ended", () => {
      if (keepListening) showError("Microphone connection বন্ধ হয়ে গেছে।");
    });

    await startRecognitionWithTrack(audioTrack);
  } catch (error) {
    stopMedia();
    const state = await microphonePermissionState();
    if (error?.name === "NotFoundError") {
      showError("কোনো microphone পাওয়া যায়নি। Windows microphone settings পরীক্ষা করুন।");
    } else if (error?.name === "NotAllowedError" || error?.name === "SecurityError" || state !== "granted") {
      showPermissionSetup(state === "denied");
    } else {
      showError(error?.message || String(error));
    }
  } finally {
    starting = false;
  }
}

function startRecognitionWithTrack(track) {
  return new Promise((resolve, reject) => {
    keepListening = true;
    recognitionStarted = false;
    recognition = createRecognition(track);

    const timeout = setTimeout(() => {
      if (recognitionStarted) return;
      keepListening = false;
      try { recognition?.abort(); } catch {}
      reject(new Error("Chrome speech recognition শুরু হয়নি। Extension reload করে আবার চেষ্টা করুন।"));
    }, 9000);

    recognition.onstart = async () => {
      recognitionStarted = true;
      clearTimeout(timeout);
      setStatus("শুনছি… বাংলায় কথা বলুন।", "listening");
      micIcon.className = "mic-icon listening";
      stopButton.hidden = false;
      await chrome.runtime.sendMessage({ type: "VOICE_LISTENING" }).catch(() => {});
      resolve();
    };

    recognition.onresult = async (event) => {
      let interim = "";
      const finals = [];

      for (let index = event.resultIndex; index < event.results.length; index += 1) {
        const transcript = event.results[index][0]?.transcript || "";
        if (event.results[index].isFinal) finals.push(transcript);
        else interim += transcript;
      }

      if (interim) {
        liveElement.hidden = false;
        liveElement.textContent = interim;
        await chrome.runtime.sendMessage({ type: "VOICE_INTERIM", text: interim }).catch(() => {});
      }

      for (const finalText of finals) {
        liveElement.hidden = false;
        liveElement.textContent = finalText;
        const result = await chrome.runtime.sendMessage({ type: "INSERT_TEXT", text: finalText });
        if (!result?.ok) {
          keepListening = false;
          try { recognition.stop(); } catch {}
          showError(result?.error || "লেখা input-এ বসানো যায়নি।");
          return;
        }
        setStatus("লেখা বসেছে—আরও বলুন।", "listening");
      }
    };

    recognition.onerror = async (event) => {
      const messages = {
        "not-allowed": "Extension-এর microphone permission দেওয়া হয়নি।",
        "service-not-allowed": "Chrome voice recognition service অনুমোদিত নয়।",
        "audio-capture": "Microphone পাওয়া যায়নি বা Windows microphone access বন্ধ।",
        network: "Network সমস্যার কারণে voice শনাক্ত করা যায়নি।",
        "no-speech": "কথা শোনা যায়নি—আবার বলুন।",
        aborted: "ভয়েস টাইপিং বন্ধ হয়েছে।"
      };

      if (event.error === "no-speech") {
        setStatus(messages[event.error], "listening");
        return;
      }

      if (event.error === "aborted" && !keepListening) return;
      clearTimeout(timeout);
      keepListening = false;
      const message = messages[event.error] || `Voice recognition error: ${event.error}`;
      showError(message);
      await chrome.runtime.sendMessage({ type: "VOICE_ERROR", message }).catch(() => {});
      if (!recognitionStarted) reject(new Error(message));
    };

    recognition.onend = () => {
      if (!keepListening) return;
      setTimeout(() => {
        if (!keepListening || !audioTrack || audioTrack.readyState !== "live") return;
        try {
          recognition = createRecognition(audioTrack);
          wireRestartedRecognition(recognition);
          startRecognitionInstance(recognition, audioTrack);
        } catch (error) {
          keepListening = false;
          showError(`Voice recognition আবার শুরু হয়নি: ${error.message}`);
        }
      }, 300);
    };

    try {
      startRecognitionInstance(recognition, track);
    } catch (error) {
      clearTimeout(timeout);
      keepListening = false;
      reject(error);
    }
  });
}

function createRecognition() {
  const instance = new SpeechRecognition();
  instance.lang = "bn-BD";
  instance.continuous = true;
  instance.interimResults = true;
  instance.maxAlternatives = 1;
  return instance;
}

function wireRestartedRecognition(instance) {
  instance.onstart = () => {
    setStatus("শুনছি… বাংলায় কথা বলুন।", "listening");
    micIcon.className = "mic-icon listening";
  };

  instance.onresult = async (event) => {
    let interim = "";
    const finals = [];
    for (let index = event.resultIndex; index < event.results.length; index += 1) {
      const transcript = event.results[index][0]?.transcript || "";
      if (event.results[index].isFinal) finals.push(transcript);
      else interim += transcript;
    }
    if (interim) {
      liveElement.hidden = false;
      liveElement.textContent = interim;
      await chrome.runtime.sendMessage({ type: "VOICE_INTERIM", text: interim }).catch(() => {});
    }
    for (const finalText of finals) {
      const result = await chrome.runtime.sendMessage({ type: "INSERT_TEXT", text: finalText });
      if (!result?.ok) {
        keepListening = false;
        showError(result?.error || "লেখা input-এ বসানো যায়নি।");
        return;
      }
      liveElement.hidden = false;
      liveElement.textContent = finalText;
      setStatus("লেখা বসেছে—আরও বলুন।", "listening");
    }
  };

  instance.onerror = async (event) => {
    if (event.error === "no-speech") return;
    if (event.error === "aborted" && !keepListening) return;
    keepListening = false;
    const message = event.error === "network"
      ? "Network সমস্যার কারণে voice শনাক্ত করা যায়নি।"
      : `Voice recognition error: ${event.error}`;
    showError(message);
    await chrome.runtime.sendMessage({ type: "VOICE_ERROR", message }).catch(() => {});
  };

  instance.onend = () => {
    if (!keepListening) return;
    setTimeout(() => {
      if (!keepListening || !audioTrack || audioTrack.readyState !== "live") return;
      recognition = createRecognition();
      wireRestartedRecognition(recognition);
      try { startRecognitionInstance(recognition, audioTrack); }
      catch (error) { showError(`Voice recognition আবার শুরু হয়নি: ${error.message}`); }
    }, 300);
  };
}

function startRecognitionInstance(instance, track) {
  // Chrome 135+ supports using an already-authorized microphone track.
  // This avoids a second hidden speech-recognition permission request.
  try {
    instance.start(track);
  } catch (error) {
    // Fallback for browsers that expose the older zero-argument method.
    if (error instanceof TypeError) instance.start();
    else throw error;
  }
}

function stopRecognition() {
  keepListening = false;
  try { recognition?.stop(); } catch {}
  recognition = null;
  stopMedia();
  chrome.runtime.sendMessage({ type: "VOICE_STOPPED" }).catch(() => {});
  setStatus("ভয়েস টাইপিং বন্ধ হয়েছে।", "idle");
  micIcon.className = "mic-icon";
  stopButton.hidden = true;
  retryButton.hidden = false;
}

function cleanup() {
  keepListening = false;
  try { recognition?.abort(); } catch {}
  recognition = null;
  stopMedia();
  try { port?.disconnect(); } catch {}
  chrome.runtime.sendMessage({ type: "VOICE_STOPPED" }).catch(() => {});
}

function stopMedia() {
  try { mediaStream?.getTracks().forEach((track) => track.stop()); } catch {}
  mediaStream = null;
  audioTrack = null;
}

function showPermissionSetup(blocked) {
  keepListening = false;
  stopMedia();
  micIcon.className = "mic-icon error";
  liveElement.hidden = true;
  hideButtons();
  setupButton.hidden = false;
  settingsButton.hidden = !blocked;
  setStatus(
    blocked
      ? "Extension-এর microphone permission Block করা আছে। Setup page খুলে permission দিন।"
      : "Gemini-এর permission আলাদা। Extension-এর জন্য একবার microphone setup করতে হবে।",
    blocked ? "error" : "permission"
  );
}

function showError(message, retry = true) {
  keepListening = false;
  stopMedia();
  micIcon.className = "mic-icon error";
  setStatus(message, "error");
  hideButtons();
  retryButton.hidden = !retry;
}

function openSetupPage() {
  const params = new URLSearchParams();
  if (activeTab?.id) params.set("returnTab", String(activeTab.id));
  chrome.tabs.create({ url: chrome.runtime.getURL(`permission.html?${params}`) });
  window.close();
}

function setStatus(message, state) {
  statusElement.textContent = message;
  statusElement.dataset.state = state || "";
}

function hideButtons() {
  setupButton.hidden = true;
  retryButton.hidden = true;
  stopButton.hidden = true;
  settingsButton.hidden = true;
}

async function microphonePermissionState() {
  try {
    const permission = await navigator.permissions.query({ name: "microphone" });
    return permission.state;
  } catch {
    return "unknown";
  }
}

function withTimeout(promise, milliseconds, message) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(message)), milliseconds);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}
