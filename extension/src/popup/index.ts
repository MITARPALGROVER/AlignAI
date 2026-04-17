import { generateFixPlan } from "../domain/review/aiSuggestionEngine.js";
import { compareUiScreens } from "../domain/review/uiDiffEngine.js";
import { ReviewImage, ReviewIssue, ReviewResult } from "../domain/review/types.js";

type RuntimeResponse<T> =
  | { ok: true; data: T }
  | { ok: false; error: string };

type LastReviewPayload = {
  dataUrl: string;
  review: ReviewResult;
};

const referenceInput = document.getElementById("reference-image") as HTMLInputElement;
const captureButton = document.getElementById("capture-tab") as HTMLButtonElement;
const reviewButton = document.getElementById("run-review") as HTMLButtonElement;
const loadLastButton = document.getElementById("load-last") as HTMLButtonElement;
const statusEl = document.getElementById("status") as HTMLDivElement;
const summaryEl = document.getElementById("summary") as HTMLDivElement;
const issuesEl = document.getElementById("issues") as HTMLDivElement;
const canvas = document.getElementById("annotation-canvas") as HTMLCanvasElement;
const ctx = (() => {
  const context = canvas.getContext("2d");
  if (!context) {
    throw new Error("Failed to initialize annotation canvas context");
  }
  return context;
})();

let referenceDataUrl: string | null = null;
let implementationDataUrl: string | null = null;

function setStatus(message: string, level: "ok" | "warn" | "error" = "ok") {
  statusEl.textContent = message;
  statusEl.className = `status ${level}`;
}

function sendMessage<T>(message: unknown): Promise<RuntimeResponse<T>> {
  return new Promise((resolve) => {
    chrome.runtime.sendMessage(message, (response) => {
      if (chrome.runtime.lastError) {
        resolve({ ok: false, error: chrome.runtime.lastError.message ?? "Runtime error" });
        return;
      }
      resolve(response as RuntimeResponse<T>);
    });
  });
}

async function fileToDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = reader.result;
      if (typeof result !== "string") {
        reject(new Error("Failed to load reference image"));
        return;
      }
      resolve(result);
    };
    reader.onerror = () => reject(new Error("Failed to read reference image"));
    reader.readAsDataURL(file);
  });
}

async function dataUrlToImage(dataUrl: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error("Unable to decode image data"));
    image.src = dataUrl;
  });
}

async function normalizeImages(referenceUrl: string, implementationUrl: string) {
  const referenceImage = await dataUrlToImage(referenceUrl);
  const implementationImage = await dataUrlToImage(implementationUrl);

  const maxWidth = 900;
  const targetWidth = Math.min(maxWidth, implementationImage.width);
  const targetHeight = Math.max(240, Math.round((implementationImage.height / implementationImage.width) * targetWidth));

  const offscreenRef = document.createElement("canvas");
  offscreenRef.width = targetWidth;
  offscreenRef.height = targetHeight;
  const refCtx = offscreenRef.getContext("2d");
  if (!refCtx) {
    throw new Error("Reference canvas context unavailable");
  }
  refCtx.drawImage(referenceImage, 0, 0, targetWidth, targetHeight);

  const offscreenImpl = document.createElement("canvas");
  offscreenImpl.width = targetWidth;
  offscreenImpl.height = targetHeight;
  const implCtx = offscreenImpl.getContext("2d");
  if (!implCtx) {
    throw new Error("Implementation canvas context unavailable");
  }
  implCtx.drawImage(implementationImage, 0, 0, targetWidth, targetHeight);

  const referenceData = refCtx.getImageData(0, 0, targetWidth, targetHeight);
  const implementationData = implCtx.getImageData(0, 0, targetWidth, targetHeight);

  return {
    referenceImage: {
      width: referenceData.width,
      height: referenceData.height,
      data: referenceData.data
    } as ReviewImage,
    implementationImage: {
      width: implementationData.width,
      height: implementationData.height,
      data: implementationData.data
    } as ReviewImage,
    implementationCanvas: offscreenImpl
  };
}

function colorForSeverity(severity: ReviewIssue["severity"]): string {
  if (severity === "high") {
    return "#ff7d7d";
  }
  if (severity === "medium") {
    return "#f7b955";
  }
  return "#42d6a4";
}

function renderAnnotations(baseCanvas: HTMLCanvasElement, issues: ReviewIssue[]) {
  canvas.width = baseCanvas.width;
  canvas.height = baseCanvas.height;

  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(baseCanvas, 0, 0);
  ctx.lineWidth = 2;
  ctx.font = "12px Trebuchet MS";

  issues.forEach((issue, index) => {
    const color = colorForSeverity(issue.severity);
    ctx.strokeStyle = color;
    ctx.fillStyle = color;
    ctx.strokeRect(issue.bbox.x, issue.bbox.y, issue.bbox.width, issue.bbox.height);
    const tag = `${index + 1}`;
    const textX = issue.bbox.x + 3;
    const textY = Math.max(12, issue.bbox.y - 4);
    ctx.fillText(tag, textX, textY);
  });
}

function renderSummary(result: ReviewResult) {
  const s = result.summary;
  summaryEl.textContent = `Design Match Score: ${s.overallScore}/100 | Issues: ${s.totalIssues} (High: ${s.highSeverityCount}, Medium: ${s.mediumSeverityCount}, Low: ${s.lowSeverityCount}) | Mismatch Rate: ${(s.mismatchRate * 100).toFixed(1)}%`;
}

function renderIssues(result: ReviewResult) {
  const fixPlan = generateFixPlan(result.issues);
  const issueItems = result.issues.slice(0, 12).map((issue, index) => {
    return `<div class="issue"><div><strong>#${index + 1} ${issue.type}</strong> <span class="meta">(${issue.severity}, score ${issue.score})</span></div><div>${issue.message}</div><div class="meta">Fix: ${issue.suggestion}</div></div>`;
  });

  const planItems = fixPlan.map((item) => {
    return `<div class="issue"><div><strong>Priority ${item.priority}: ${item.title}</strong></div><div>${item.rationale}</div><div class="meta">${item.actions[0]}</div></div>`;
  });

  issuesEl.innerHTML = `<div class="issue"><strong>AI Fix Plan</strong></div>${planItems.join("")}<div class="issue"><strong>Detected Issues</strong></div>${issueItems.join("")}`;
}

async function runReview() {
  if (!referenceDataUrl) {
    setStatus("Upload a Figma reference image first.", "error");
    return;
  }

  if (!implementationDataUrl) {
    setStatus("Capture the implemented screen first.", "error");
    return;
  }

  setStatus("Running AI-assisted visual review...", "warn");

  const normalized = await normalizeImages(referenceDataUrl, implementationDataUrl);
  const result = compareUiScreens(normalized.referenceImage, normalized.implementationImage, {
    blockSize: 22,
    colorThreshold: 30,
    edgeThreshold: 0.11,
    maxIssues: 30
  });

  renderSummary(result);
  renderIssues(result);
  renderAnnotations(normalized.implementationCanvas, result.issues);

  await sendMessage({
    type: "save-last-review",
    payload: {
      reviewResult: {
        dataUrl: implementationDataUrl,
        review: result
      }
    }
  });

  setStatus("Review completed. Issues are prioritized and annotated.", "ok");
}

async function captureImplementationScreen() {
  setStatus("Capturing current tab...", "warn");
  const response = await sendMessage<{ dataUrl: string }>({ type: "capture-visible-tab" });
  if (!response.ok) {
    setStatus(response.error, "error");
    return;
  }

  implementationDataUrl = response.data.dataUrl;
  setStatus("Implemented screen captured successfully.", "ok");
}

async function loadLastReview() {
  const response = await sendMessage<LastReviewPayload | null>({ type: "get-last-review" });
  if (!response.ok) {
    setStatus(response.error, "error");
    return;
  }

  if (!response.data) {
    setStatus("No saved review found yet.", "warn");
    return;
  }

  implementationDataUrl = response.data.dataUrl;
  renderSummary(response.data.review);
  renderIssues(response.data.review);

  const screenshot = await dataUrlToImage(response.data.dataUrl);
  const offscreen = document.createElement("canvas");
  offscreen.width = screenshot.width;
  offscreen.height = screenshot.height;
  const offscreenCtx = offscreen.getContext("2d");
  if (!offscreenCtx) {
    throw new Error("Unable to render saved review screenshot");
  }
  offscreenCtx.drawImage(screenshot, 0, 0);
  renderAnnotations(offscreen, response.data.review.issues);

  setStatus("Loaded saved review from extension storage.", "ok");
}

referenceInput.addEventListener("change", async () => {
  const file = referenceInput.files?.[0];
  if (!file) {
    return;
  }

  try {
    referenceDataUrl = await fileToDataUrl(file);
    setStatus("Reference image loaded.", "ok");
  } catch (error) {
    const message = error instanceof Error ? error.message : "Failed to load reference image";
    setStatus(message, "error");
  }
});

captureButton.addEventListener("click", () => {
  void captureImplementationScreen();
});

reviewButton.addEventListener("click", () => {
  void runReview();
});

loadLastButton.addEventListener("click", () => {
  void loadLastReview();
});
