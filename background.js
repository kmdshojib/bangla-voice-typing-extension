const SESSION_KEY = "banglaVoiceTarget";
const frameKey = (tabId) => `banglaVoiceFrame_${tabId}`;
let popupPortCount = 0;

chrome.runtime.onInstalled.addListener(resetExtensionState);
chrome.runtime.onStartup.addListener(resetExtensionState);

chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== "bangla-voice-popup") return;
  popupPortCount += 1;

  port.onDisconnect.addListener(async () => {
    popupPortCount = Math.max(0, popupPortCount - 1);
    if (popupPortCount === 0) await markStopped();
  });
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  const reply = (promise) => {
    promise.then(sendResponse).catch((error) => {
      sendResponse({ ok: false, error: error?.message || String(error) });
    });
    return true;
  };

  switch (message?.type) {
    case "EDITOR_FOCUSED":
      return reply(rememberEditor(sender));
    case "PREPARE_TARGET":
      return reply(prepareTarget(message.tab));
    case "INSERT_TEXT":
      return reply(insertText(message.text || ""));
    case "VOICE_LISTENING":
      return reply(markListening(message.interim || ""));
    case "VOICE_INTERIM":
      return reply(showInterim(message.text || ""));
    case "VOICE_ERROR":
      return reply(markError(message.message || "Voice typing error"));
    case "VOICE_STOPPED":
      return reply(markStopped());
    default:
      return false;
  }
});

chrome.tabs.onRemoved.addListener(async (tabId) => {
  const session = await getSession();
  if (session?.tabId === tabId) await markStopped();
});

async function resetExtensionState() {
  await chrome.storage.session.remove(SESSION_KEY);
  await resetBadge();
}

async function rememberEditor(sender) {
  if (sender.tab?.id === undefined) return { ok: false };
  await chrome.storage.session.set({ [frameKey(sender.tab.id)]: sender.frameId ?? 0 });
  return { ok: true };
}

async function prepareTarget(tab) {
  if (!tab?.id || !/^(https?):/i.test(tab.url || "")) {
    return { ok: false, error: "এই browser page-এ extension কাজ করবে না। একটি সাধারণ website খুলুন।" };
  }

  await ensureContentScript(tab.id);
  const saved = await chrome.storage.session.get(frameKey(tab.id));
  const preferredFrame = saved[frameKey(tab.id)] ?? 0;

  let response = await pingTarget(tab.id, preferredFrame);
  let frameId = preferredFrame;

  if (!response?.ok && preferredFrame !== 0) {
    response = await pingTarget(tab.id, 0);
    frameId = 0;
  }

  if (!response?.ok) {
    return {
      ok: false,
      error: "আগে যে input বা text box-এ লিখবেন সেখানে click করুন, তারপর extension icon চাপুন।"
    };
  }

  await chrome.storage.session.set({
    [SESSION_KEY]: {
      tabId: tab.id,
      frameId: response.frameId ?? frameId,
      windowId: tab.windowId,
      preparedAt: Date.now()
    }
  });

  await sendToTarget({ type: "SHOW_VOICE_STATUS", message: "মাইক্রোফোন প্রস্তুত হচ্ছে…", tone: "info" });
  return { ok: true };
}

async function pingTarget(tabId, frameId) {
  try {
    return await chrome.tabs.sendMessage(tabId, { type: "HAS_EDITABLE_TARGET" }, { frameId });
  } catch {
    return null;
  }
}

async function ensureContentScript(tabId) {
  try {
    const response = await chrome.tabs.sendMessage(tabId, { type: "PING_BANGLA_VOICE" }, { frameId: 0 });
    if (response?.ok) return;
  } catch {}

  try {
    await chrome.scripting.executeScript({
      target: { tabId, allFrames: true },
      files: ["content.js"]
    });
  } catch (error) {
    const message = String(error?.message || error);
    if (message.includes("Cannot access") || message.includes("extensions gallery")) {
      throw new Error("এই browser page-এ extension কাজ করতে পারে না। একটি সাধারণ website ব্যবহার করুন।");
    }
    throw new Error(`Page-এর সঙ্গে সংযোগ করা যায়নি: ${message}`);
  }

  await new Promise((resolve) => setTimeout(resolve, 100));
}

async function insertText(rawText) {
  const text = transformCommands(rawText);
  if (!text) return { ok: true };

  const response = await sendToTarget({ type: "INSERT_RECOGNIZED_TEXT", text });
  if (!response?.ok) {
    const error = response?.error || "Selected input-এ লেখা বসানো যায়নি।";
    await markError(error);
    return { ok: false, error };
  }

  return { ok: true, text };
}

async function markListening(interim = "") {
  await chrome.action.setBadgeText({ text: "ON" });
  await chrome.action.setBadgeBackgroundColor({ color: "#16a34a" });
  await chrome.action.setTitle({ title: "বাংলা ভয়েস টাইপিং চলছে" });
  await sendToTarget({
    type: interim ? "SHOW_INTERIM_TEXT" : "SHOW_VOICE_STATUS",
    text: interim,
    message: "শুনছি… বাংলায় কথা বলুন।",
    tone: "listening"
  }).catch(() => {});
  return { ok: true };
}

async function showInterim(text) {
  await sendToTarget({ type: "SHOW_INTERIM_TEXT", text: text || "শুনছি…" }).catch(() => {});
  return { ok: true };
}

async function markError(message) {
  await chrome.action.setBadgeText({ text: "!" });
  await chrome.action.setBadgeBackgroundColor({ color: "#dc2626" });
  await chrome.action.setTitle({ title: message });
  await sendToTarget({ type: "SHOW_VOICE_STATUS", message, tone: "error" }).catch(() => {});
  return { ok: false, error: message };
}

async function markStopped() {
  await resetBadge();
  await sendToTarget({ type: "VOICE_STOPPED" }).catch(() => {});
  return { ok: true };
}

async function resetBadge() {
  await chrome.action.setBadgeText({ text: "" });
  await chrome.action.setTitle({ title: "বাংলা ভয়েস টাইপিং" });
}

async function getSession() {
  const data = await chrome.storage.session.get(SESSION_KEY);
  return data[SESSION_KEY] || null;
}

async function sendToTarget(message) {
  const session = await getSession();
  if (!session) return { ok: false, error: "Input target পাওয়া যায়নি।" };
  return chrome.tabs.sendMessage(session.tabId, message, { frameId: session.frameId });
}

function transformCommands(rawText) {
  let text = String(rawText || "").trim();
  const replacements = [
    [/নতুন\s+প্যারাগ্রাফ/gi, "\n\n"],
    [/নতুন\s+লাইন/gi, "\n"],
    [/প্রশ্নবোধক\s*(চিহ্ন)?/gi, "?"],
    [/বিস্ময়বোধক\s*(চিহ্ন)?/gi, "!"],
    [/দাঁ[ড়ড়]ি/gi, "।"],
    [/ফুল\s*স্টপ/gi, "."],
    [/কমা/gi, ","]
  ];

  for (const [pattern, replacement] of replacements) text = text.replace(pattern, replacement);
  return text
    .replace(/\s+([,.;!?।])/g, "$1")
    .replace(/([,.;!?।])(?=\S)/g, "$1 ")
    .replace(/ *\n */g, "\n")
    .trim();
}
