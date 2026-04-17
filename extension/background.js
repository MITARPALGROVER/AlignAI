chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (!message || typeof message !== "object") {
    return false;
  }

  if (message.action !== "open-extension-ui") {
    return false;
  }

  (async () => {
    try {
      try {
        if (chrome.action && typeof chrome.action.openPopup === "function") {
          await chrome.action.openPopup();
          sendResponse({ ok: true, mode: "popup" });
          return;
        }
      } catch {
        // Fallback below opens popup.html in a tab.
      }

      const url = chrome.runtime.getURL("popup.html");
      await chrome.tabs.create({ url });
      sendResponse({ ok: true, mode: "tab" });
    } catch (error) {
      const messageText = error instanceof Error ? error.message : String(error);
      console.error("[AlignAI][background] open-extension-ui failed", messageText);
      sendResponse({ ok: false, error: messageText });
    }
  })();

  return true;
});
