interface CaptureVisibleTabMessage {
  type: "capture-visible-tab";
}

interface SaveLastReviewMessage {
  type: "save-last-review";
  payload: {
    reviewResult: unknown;
  };
}

interface GetLastReviewMessage {
  type: "get-last-review";
}

type RuntimeMessage = CaptureVisibleTabMessage | SaveLastReviewMessage | GetLastReviewMessage;

chrome.runtime.onInstalled.addListener(() => {
  console.log("AlignAI UI Review Assistant installed");
});

chrome.runtime.onMessage.addListener((message: RuntimeMessage, _sender, sendResponse) => {
  void (async () => {
    try {
      if (message.type === "capture-visible-tab") {
        const dataUrl = await new Promise<string>((resolve, reject) => {
          chrome.tabs.captureVisibleTab({ format: "png" }, (capturedUrl) => {
            if (chrome.runtime.lastError) {
              reject(new Error(chrome.runtime.lastError.message ?? "Failed to capture tab"));
              return;
            }
            resolve(capturedUrl);
          });
        });
        sendResponse({ ok: true, data: { dataUrl } });
        return;
      }

      if (message.type === "save-last-review") {
        await chrome.storage.local.set({ "alignai.lastReview": message.payload.reviewResult });
        sendResponse({ ok: true, data: { saved: true } });
        return;
      }

      if (message.type === "get-last-review") {
        const result = await chrome.storage.local.get("alignai.lastReview");
        const lastReview = result["alignai.lastReview"] ?? null;
        sendResponse({ ok: true, data: lastReview });
        return;
      }

      sendResponse({ ok: false, error: "Unknown message type" });
    } catch (error) {
      const messageText = error instanceof Error ? error.message : "Unknown runtime error";
      sendResponse({ ok: false, error: messageText });
    }
  })();

  return true;
});
