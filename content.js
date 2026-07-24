(() => {
  if (globalThis.__banglaVoiceTypingV16Loaded) return;
  globalThis.__banglaVoiceTypingV16Loaded = true;

  let lastEditable = null;
  let lastRange = null;
  let statusRoot = null;
  let statusTimer = null;
  const INPUT_TYPES = new Set(["text", "search", "email", "url", "tel"]);

  function isEditable(element) {
    if (!(element instanceof HTMLElement)) return false;
    if (element instanceof HTMLTextAreaElement) return !element.disabled && !element.readOnly;
    if (element instanceof HTMLInputElement) {
      return INPUT_TYPES.has(element.type) && !element.disabled && !element.readOnly;
    }
    return element.isContentEditable || element.getAttribute("role") === "textbox";
  }

  function findEditable(node) {
    let element = node?.nodeType === Node.ELEMENT_NODE ? node : node?.parentElement;
    while (element instanceof HTMLElement) {
      if (isEditable(element)) return element;
      const parent = element.parentElement;
      if (parent) {
        element = parent;
      } else {
        const root = element.getRootNode?.();
        element = root instanceof ShadowRoot ? root.host : null;
      }
    }
    return null;
  }

  function editableFromEvent(event) {
    for (const item of event.composedPath?.() || []) {
      const editable = findEditable(item);
      if (editable) return editable;
    }
    return findEditable(event.target);
  }

  function deepActiveElement(root = document) {
    let active = root.activeElement || null;
    while (active?.shadowRoot?.activeElement) active = active.shadowRoot.activeElement;
    return active;
  }

  function currentTarget() {
    const active = findEditable(deepActiveElement());
    if (active) return active;
    return lastEditable && lastEditable.isConnected ? lastEditable : null;
  }

  function remember(element) {
    if (!isEditable(element)) return;
    lastEditable = element;
    chrome.runtime.sendMessage({ type: "EDITOR_FOCUSED" }).catch(() => {});
  }

  document.addEventListener("focusin", (event) => {
    const editable = editableFromEvent(event);
    if (editable) remember(editable);
  }, true);

  document.addEventListener("pointerdown", (event) => {
    const editable = editableFromEvent(event);
    if (editable) remember(editable);
  }, true);

  document.addEventListener("selectionchange", () => {
    const selection = document.getSelection();
    if (!selection || selection.rangeCount === 0) return;
    const range = selection.getRangeAt(0);
    const editable = findEditable(range.commonAncestorContainer);
    if (!editable || !(editable.isContentEditable || editable.getAttribute("role") === "textbox")) return;
    lastRange = range.cloneRange();
    remember(editable);
  });

  const initial = findEditable(deepActiveElement());
  if (initial) remember(initial);

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (message?.type === "PING_BANGLA_VOICE") {
      sendResponse({ ok: true });
      return false;
    }

    if (message?.type === "HAS_EDITABLE_TARGET") {
      sendResponse({ ok: Boolean(currentTarget()) });
      return false;
    }

    if (message?.type === "INSERT_RECOGNIZED_TEXT") {
      try {
        const ok = insertText(message.text || "");
        sendResponse(ok
          ? { ok: true }
          : { ok: false, error: "Selected field পাওয়া যায়নি। আবার field-এ click করুন।" });
      } catch (error) {
        sendResponse({ ok: false, error: error?.message || String(error) });
      }
      return false;
    }

    if (message?.type === "SHOW_INTERIM_TEXT") {
      showIndicator(message.text || "শুনছি…", "listening", false);
      sendResponse({ ok: true });
      return false;
    }

    if (message?.type === "SHOW_VOICE_STATUS") {
      showIndicator(message.message || "", message.tone || "info", message.tone === "error");
      sendResponse({ ok: true });
      return false;
    }

    if (message?.type === "VOICE_STOPPED") {
      hideIndicator();
      sendResponse({ ok: true });
      return false;
    }

    return false;
  });

  function insertText(rawText) {
    const element = currentTarget();
    if (!element || !String(rawText).trim()) return false;

    if (element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement) {
      return insertIntoFormControl(element, rawText);
    }

    if (element.isContentEditable || element.getAttribute("role") === "textbox") {
      return insertIntoRichEditor(element, rawText);
    }

    return false;
  }

  function insertIntoFormControl(element, rawText) {
    const start = Number.isInteger(element.selectionStart) ? element.selectionStart : element.value.length;
    const end = Number.isInteger(element.selectionEnd) ? element.selectionEnd : start;
    const previous = start > 0 ? element.value.charAt(start - 1) : "";
    const text = prepareText(rawText, previous);
    if (!text) return true;

    element.focus({ preventScroll: true });
    const beforeInput = new InputEvent("beforeinput", {
      bubbles: true,
      composed: true,
      cancelable: true,
      inputType: "insertText",
      data: text
    });
    element.dispatchEvent(beforeInput);
    if (beforeInput.defaultPrevented) return false;

    const nextValue = element.value.slice(0, start) + text + element.value.slice(end);
    const prototype = element instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(prototype, "value")?.set;
    if (!setter) throw new Error("এই input type-এ লেখা বসানো যায়নি।");

    setter.call(element, nextValue);
    const caret = start + text.length;
    element.setSelectionRange(caret, caret);
    element.dispatchEvent(new InputEvent("input", {
      bubbles: true,
      composed: true,
      inputType: "insertText",
      data: text
    }));
    element.dispatchEvent(new Event("change", { bubbles: true }));
    return true;
  }

  function insertIntoRichEditor(element, rawText) {
    element.focus({ preventScroll: true });
    const selection = document.getSelection();
    if (!selection) return false;

    const range = usableRange(element);
    selection.removeAllRanges();
    selection.addRange(range);

    const previous = characterBefore(element, range);
    const text = prepareText(rawText, previous);
    if (!text) return true;

    const beforeInput = new InputEvent("beforeinput", {
      bubbles: true,
      composed: true,
      cancelable: true,
      inputType: "insertText",
      data: text
    });
    element.dispatchEvent(beforeInput);

    let inserted = false;
    if (!beforeInput.defaultPrevented) {
      try { inserted = document.execCommand("insertText", false, text); } catch {}
    }

    if (!inserted) {
      range.deleteContents();
      const fragment = document.createDocumentFragment();
      const lines = text.split("\n");
      let lastNode = null;

      lines.forEach((line, index) => {
        if (index > 0) {
          const br = document.createElement("br");
          fragment.appendChild(br);
          lastNode = br;
        }
        if (line) {
          const node = document.createTextNode(line);
          fragment.appendChild(node);
          lastNode = node;
        }
      });

      range.insertNode(fragment);
      if (lastNode) range.setStartAfter(lastNode);
      range.collapse(true);
      selection.removeAllRanges();
      selection.addRange(range);
    }

    element.dispatchEvent(new InputEvent("input", {
      bubbles: true,
      composed: true,
      inputType: "insertText",
      data: text
    }));
    saveCurrentRange(element);
    return true;
  }

  function usableRange(element) {
    if (lastRange && element.contains(lastRange.commonAncestorContainer)) return lastRange.cloneRange();
    const range = document.createRange();
    range.selectNodeContents(element);
    range.collapse(false);
    return range;
  }

  function saveCurrentRange(element) {
    const selection = document.getSelection();
    if (!selection || selection.rangeCount === 0) return;
    const range = selection.getRangeAt(0);
    if (element.contains(range.commonAncestorContainer)) lastRange = range.cloneRange();
  }

  function characterBefore(element, range) {
    const probe = document.createRange();
    probe.selectNodeContents(element);
    try { probe.setEnd(range.startContainer, range.startOffset); } catch { return ""; }
    return probe.toString().slice(-1);
  }

  function prepareText(rawText, previous) {
    let text = String(rawText).replace(/^[ \t]+|[ \t]+$/g, "");
    if (!text) return "";
    const punctuation = /^[,.;!?।:]/.test(text);
    const lineBreak = /^\n/.test(text);
    if (previous && !/[\s\n]/.test(previous) && !punctuation && !lineBreak) text = ` ${text}`;
    if (!/[\s\n]$/.test(text)) text += " ";
    return text;
  }

  function ensureIndicator() {
    if (statusRoot?.isConnected) return statusRoot;
    statusRoot = document.createElement("div");
    statusRoot.id = "__bangla_voice_typing_status_v16";
    statusRoot.innerHTML = '<span>🎙️</span><span class="text"></span>';
    Object.assign(statusRoot.style, {
      position: "fixed",
      right: "18px",
      bottom: "18px",
      zIndex: "2147483647",
      display: "flex",
      alignItems: "center",
      gap: "9px",
      maxWidth: "430px",
      padding: "10px 13px",
      borderRadius: "14px",
      background: "#1d4ed8",
      color: "white",
      boxShadow: "0 12px 36px rgba(0,0,0,.28)",
      fontFamily: 'Inter, "Noto Sans Bengali", "Hind Siliguri", system-ui, sans-serif',
      fontSize: "14px",
      lineHeight: "1.4"
    });
    (document.body || document.documentElement).appendChild(statusRoot);
    return statusRoot;
  }

  function showIndicator(message, tone, autoHide) {
    if (!message) return;
    const root = ensureIndicator();
    root.querySelector(".text").textContent = message;
    const backgrounds = {
      listening: "#166534",
      error: "#b91c1c",
      warning: "#a16207",
      info: "#1d4ed8"
    };
    root.style.background = backgrounds[tone] || backgrounds.info;
    root.style.display = "flex";
    clearTimeout(statusTimer);
    if (autoHide) statusTimer = setTimeout(hideIndicator, 6500);
  }

  function hideIndicator() {
    if (statusRoot) statusRoot.style.display = "none";
  }
})();
