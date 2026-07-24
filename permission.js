const enableButton = document.getElementById("enableButton");
const returnButton = document.getElementById("returnButton");
const settingsButton = document.getElementById("settingsButton");
const statusElement = document.getElementById("status");
const returnTab = Number(new URLSearchParams(location.search).get("returnTab")) || null;

let permissionStream = null;

enableButton.addEventListener("click", requestPermission);
returnButton.addEventListener("click", returnToWebsite);
settingsButton.addEventListener("click", () => {
  chrome.tabs.create({ url: "chrome://settings/content/microphone" });
});

checkPermission();

async function checkPermission() {
  const state = await permissionState();
  if (state === "granted") showSuccess();
  else if (state === "denied") showBlocked();
}

async function requestPermission() {
  enableButton.disabled = true;
  settingsButton.hidden = true;
  setStatus("Chrome prompt-এ Allow চাপুন…");

  try {
    permissionStream = await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true
      }
    });

    const track = permissionStream.getAudioTracks()[0];
    if (!track) throw new Error("Microphone audio track পাওয়া যায়নি।");
    await chrome.storage.local.set({ microphonePermissionCompleted: true });
    showSuccess();
  } catch (error) {
    const state = await permissionState();
    if (error?.name === "NotFoundError") {
      setStatus("কোনো microphone পাওয়া যায়নি। Windows microphone settings পরীক্ষা করুন।", "error");
    } else if (error?.name === "NotAllowedError" || error?.name === "SecurityError" || state === "denied") {
      showBlocked();
    } else {
      setStatus(`Microphone error: ${error?.message || error}`, "error");
    }
  } finally {
    stopStream();
    enableButton.disabled = false;
  }
}

function showSuccess() {
  setStatus("Permission দেওয়া হয়েছে। এখন website-এ ফিরে extension icon চাপুন।", "ok");
  enableButton.hidden = true;
  settingsButton.hidden = true;
  returnButton.hidden = false;
}

function showBlocked() {
  setStatus("Permission Block করা আছে। Chrome microphone settings থেকে এই extension-কে Allow করুন, তারপর page reload করুন।", "error");
  enableButton.textContent = "আবার permission চাইুন";
  enableButton.hidden = false;
  settingsButton.hidden = false;
}

async function returnToWebsite() {
  stopStream();
  if (returnTab) {
    try {
      await chrome.tabs.update(returnTab, { active: true });
      const tab = await chrome.tabs.get(returnTab);
      if (tab.windowId) await chrome.windows.update(tab.windowId, { focused: true });
    } catch {}
  }
  window.close();
}

function stopStream() {
  try { permissionStream?.getTracks().forEach((track) => track.stop()); } catch {}
  permissionStream = null;
}

function setStatus(message, className = "") {
  statusElement.textContent = message;
  statusElement.className = className;
}

async function permissionState() {
  try {
    const permission = await navigator.permissions.query({ name: "microphone" });
    return permission.state;
  } catch {
    return "unknown";
  }
}
