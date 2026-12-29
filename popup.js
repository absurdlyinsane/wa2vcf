const startBtn = document.getElementById("startBtn");
const stopBtn = document.getElementById("stopBtn");
const statusEl = document.getElementById("status");

function showProgress(progress) {
  if (!progress) return;
  statusEl.textContent = progress.text || "Ready";
  statusEl.style.color = progress.error ? "#b3261e" : (progress.done ? "#008069" : "#54656f");
  startBtn.disabled = Boolean(progress.running);
  stopBtn.disabled = !progress.running;
}

async function refreshStatus() {
  try {
    const { waExportProgress } = await chrome.storage.local.get("waExportProgress");
    showProgress(waExportProgress);
  } catch (_) {
    statusEl.textContent = "Could not read export status.";
  }
}

startBtn.addEventListener("click", async () => {
  startBtn.disabled = true;
  statusEl.style.color = "#54656f";
  statusEl.textContent = "Starting…";

  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab?.id || !tab.url?.startsWith("https://web.whatsapp.com/")) {
      throw new Error("Please open web.whatsapp.com first.");
    }

    await chrome.storage.local.set({
      waExportProgress: { text: "Starting automatic export…", running: true, updatedAt: Date.now() },
      waExportTabId: tab.id
    });

    let response;
    try {
      response = await chrome.tabs.sendMessage(tab.id, { type: "WA_EXPORT_START" });
    } catch (_) {
      // The tab may have been opened before the extension was installed or reloaded.
      await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ["content.js"] });
      response = await chrome.tabs.sendMessage(tab.id, { type: "WA_EXPORT_START" });
    }

    if (!response?.ok) throw new Error("The exporter could not start in this WhatsApp tab.");
    statusEl.textContent = response.alreadyRunning ? "An export is already running." : "Export started. You can close this popup.";
    stopBtn.disabled = false;
  } catch (error) {
    statusEl.style.color = "#b3261e";
    statusEl.textContent = error?.message || String(error);
    startBtn.disabled = false;
    stopBtn.disabled = true;
  }
});

stopBtn.addEventListener("click", async () => {
  try {
    const { waExportTabId } = await chrome.storage.local.get("waExportTabId");
    if (Number.isInteger(waExportTabId)) {
      await chrome.tabs.sendMessage(waExportTabId, { type: "WA_EXPORT_STOP" });
    }
    statusEl.textContent = "Stopping after the current contact…";
  } catch (error) {
    statusEl.textContent = "Could not send the stop request: " + (error?.message || String(error));
  }
});

chrome.storage.onChanged.addListener((changes, areaName) => {
  if (areaName === "local" && changes.waExportProgress) {
    showProgress(changes.waExportProgress.newValue);
  }
});

refreshStatus();
