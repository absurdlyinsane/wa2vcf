const attachedTabs = new Set();

async function ensureDebuggerAttached(tabId) {
  if (attachedTabs.has(tabId)) return;

  const targets = await chrome.debugger.getTargets();
  const current = targets.find((target) => target.tabId === tabId);
  if (!current) throw new Error("The WhatsApp tab is no longer available.");

  if (!current.attached) {
    await chrome.debugger.attach({ tabId }, "1.3");
  }
  attachedTabs.add(tabId);
}

async function sendCDP(tabId, method, params = {}) {
  await ensureDebuggerAttached(tabId);
  return chrome.debugger.sendCommand({ tabId }, method, params);
}

async function handleCDP(message, tabId) {
  if (!Number.isInteger(tabId)) throw new Error("Missing WhatsApp tab ID.");

  switch (message.action) {
    case "attach":
    case "ping":
      await ensureDebuggerAttached(tabId);
      return true;

    case "click": {
      const { x, y } = message;
      if (!Number.isFinite(x) || !Number.isFinite(y)) throw new Error("Invalid click coordinates.");
      await sendCDP(tabId, "Input.dispatchMouseEvent", {
        type: "mouseMoved", x, y
      });
      await sendCDP(tabId, "Input.dispatchMouseEvent", {
        type: "mousePressed", x, y, button: "left", clickCount: 1
      });
      await sendCDP(tabId, "Input.dispatchMouseEvent", {
        type: "mouseReleased", x, y, button: "left", clickCount: 1
      });
      return true;
    }

    case "type": {
      const text = String(message.text ?? "");
      await sendCDP(tabId, "Input.dispatchKeyEvent", {
        type: "keyDown", key: "Control", code: "ControlLeft", windowsVirtualKeyCode: 17, modifiers: 2
      });
      await sendCDP(tabId, "Input.dispatchKeyEvent", {
        type: "keyDown", key: "a", code: "KeyA", windowsVirtualKeyCode: 65, modifiers: 2
      });
      await sendCDP(tabId, "Input.dispatchKeyEvent", {
        type: "keyUp", key: "a", code: "KeyA", windowsVirtualKeyCode: 65, modifiers: 2
      });
      await sendCDP(tabId, "Input.dispatchKeyEvent", {
        type: "keyUp", key: "Control", code: "ControlLeft", windowsVirtualKeyCode: 17
      });
      if (text) await sendCDP(tabId, "Input.insertText", { text });
      return true;
    }

    case "pressEscape":
      await sendCDP(tabId, "Input.dispatchKeyEvent", {
        type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27
      });
      await sendCDP(tabId, "Input.dispatchKeyEvent", {
        type: "keyUp", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27
      });
      return true;

    case "detach":
      try {
        if (attachedTabs.has(tabId)) await chrome.debugger.detach({ tabId });
      } catch (_) {
        // The tab may have navigated or Chrome may already have detached the debugger.
      }
      attachedTabs.delete(tabId);
      return true;

    default:
      throw new Error(`Unknown debugger action: ${message.action}`);
  }
}

chrome.debugger.onDetach.addListener((source) => {
  if (Number.isInteger(source.tabId)) attachedTabs.delete(source.tabId);
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.type !== "WA_CDP") return false;
  const tabId = sender.tab?.id;
  handleCDP(message, tabId)
    .then((result) => sendResponse({ ok: true, result }))
    .catch((error) => sendResponse({ ok: false, error: error?.message || String(error) }));
  return true;
});
