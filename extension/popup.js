const STORAGE_KEYS = {
  FIGMA_TOKEN: "alignai_figma_token",
  OPENROUTER_KEY: "alignai_openrouter_key",
  LEGACY_CLAUDE_KEY: "alignai_claude_key",
  FIGMA_URL: "alignai_figma_url",
  LAST_REVIEW_RESULT: "alignai_last_review_result",
  REVIEW_CACHE: "alignai_review_cache"
};

const OPENROUTER_MODEL = "nvidia/nemotron-3-super-120b-a12b:free";
const REVIEW_CACHE_VERSION = "v5";
const MAX_REPEATED_PATTERN_ISSUES = 6;
const REVIEW_SPEED_PROFILE = {
  primaryMaxTokens: 1400,
  primaryMaxIssues: 14,
  recoveryIssueThreshold: 8,
  recoveryMaxSections: 3,
  recoverySectionMaxTokens: 850,
  recoverySectionTimeoutMs: 12000,
  recoveryMaxMergedIssues: 36,
  sectionPageElements: 28,
  sectionFigmaNodes: 36
};

const SEVERITY_ORDER = {
  critical: 0,
  major: 1,
  minor: 2
};

const state = {
  isRunning: false,
  isTestingApi: false,
  reviewProgressPercent: 0,
  reviewProgressRampTimer: null,
  reviewProgressHideTimer: null
};

const refs = {};

function safeStringifyForLog(value) {
  if (typeof value === "string") {
    return value;
  }

  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

function logError(context, error, meta) {
  const normalizedError = error instanceof Error
    ? {
      name: error.name,
      message: error.message,
      stack: error.stack
    }
    : error;

  const payload = {
    context,
    error: normalizedError,
    meta: meta || null
  };

  try {
    const errorText = safeStringifyForLog(normalizedError);
    const metaText = meta ? safeStringifyForLog(meta) : "";
    console.error(`[AlignAI][popup] ${context}`);
    console.error("[AlignAI][popup][error]", errorText);
    console.error("[AlignAI][popup][error-json]", errorText);
    if (meta) {
      console.error("[AlignAI][popup][meta]", metaText);
      console.error("[AlignAI][popup][meta-json]", metaText);
    }
    console.error("[AlignAI][popup][json]", JSON.stringify(payload, null, 2));
  } catch {
    console.error(`[AlignAI][popup] ${context}:`, String(normalizedError));
  }
}

document.addEventListener("DOMContentLoaded", () => {
  cacheRefs();
  bindEvents();
  loadState().catch((error) => {
    showError(error.message || "Failed to load saved settings.", error);
  });
});

function cacheRefs() {
  refs.figmaToken = document.getElementById("figmaToken");
  refs.openrouterKey = document.getElementById("openrouterKey") || document.getElementById("claudeKey");
  refs.testOpenrouter = document.getElementById("testOpenrouter");
  refs.apiStatus = document.getElementById("apiStatus");
  refs.figmaUrl = document.getElementById("figmaUrl");
  refs.runReview = document.getElementById("runReview");
  refs.resetSession = document.getElementById("resetSession");
  refs.runReviewLabel = document.getElementById("runReviewLabel");
  refs.runSpinner = document.getElementById("runSpinner");
  refs.reviewProgress = document.getElementById("reviewProgress");
  refs.reviewProgressLabel = document.getElementById("reviewProgressLabel");
  refs.reviewProgressValue = document.getElementById("reviewProgressValue");
  refs.reviewProgressFill = document.getElementById("reviewProgressFill");
  refs.inlineError = document.getElementById("inlineError");
  refs.matchScore = document.getElementById("matchScore");
  refs.summary = document.getElementById("summary");
  refs.issuesList = document.getElementById("issuesList");
}

function bindEvents() {
  if (refs.figmaToken) {
    refs.figmaToken.addEventListener("input", persistSettings);
  }

  if (refs.openrouterKey) {
    refs.openrouterKey.addEventListener("input", persistSettings);
  }

  if (refs.figmaUrl) {
    refs.figmaUrl.addEventListener("input", persistSettings);
  }

  if (refs.testOpenrouter) {
    refs.testOpenrouter.addEventListener("click", testOpenRouterConnection);
  }

  if (refs.resetSession) {
    refs.resetSession.addEventListener("click", resetSessionHistory);
  }

  if (!refs.runReview) {
    logError("missing required popup element", new Error("#runReview not found"));
    return;
  }

  refs.runReview.addEventListener("click", runReview);
}

async function loadState() {
  const saved = await storageGet([
    STORAGE_KEYS.FIGMA_TOKEN,
    STORAGE_KEYS.OPENROUTER_KEY,
    STORAGE_KEYS.LEGACY_CLAUDE_KEY,
    STORAGE_KEYS.FIGMA_URL,
    STORAGE_KEYS.LAST_REVIEW_RESULT
  ]);

  if (refs.figmaToken) {
    refs.figmaToken.value = saved[STORAGE_KEYS.FIGMA_TOKEN] || "";
  }

  if (refs.openrouterKey) {
    refs.openrouterKey.value =
      saved[STORAGE_KEYS.OPENROUTER_KEY]
      || saved[STORAGE_KEYS.LEGACY_CLAUDE_KEY]
      || "";
  }

  if (refs.figmaUrl) {
    refs.figmaUrl.value = saved[STORAGE_KEYS.FIGMA_URL] || "";
  }

  const restoredResult = normalizeStoredReviewResult(saved[STORAGE_KEYS.LAST_REVIEW_RESULT]);
  if (restoredResult) {
    renderResults(restoredResult);
  } else {
    renderResults({
      matchScore: null,
      summary: "Run a full-page review to see results.",
      issues: []
    });
  }

  setApiStatus("", "info");
}

async function persistSettings() {
  const figmaToken = refs.figmaToken ? refs.figmaToken.value.trim() : "";
  const openrouterKey = refs.openrouterKey ? refs.openrouterKey.value.trim() : "";
  const figmaUrl = refs.figmaUrl ? refs.figmaUrl.value.trim() : "";

  await storageSet({
    [STORAGE_KEYS.FIGMA_TOKEN]: figmaToken,
    [STORAGE_KEYS.OPENROUTER_KEY]: openrouterKey,
    [STORAGE_KEYS.FIGMA_URL]: figmaUrl
  });
}

async function runReview() {
  if (state.isRunning) {
    return;
  }

  clearError();

  if (!refs.figmaToken || !refs.figmaUrl) {
    showError("Popup UI is missing required fields. Reload the extension.");
    return;
  }

  const figmaToken = refs.figmaToken.value.trim();
  const openrouterKey = refs.openrouterKey ? refs.openrouterKey.value.trim() : "";
  const figmaUrl = refs.figmaUrl.value.trim();

  if (!figmaToken) {
    showError("Figma API token is required.");
    return;
  }

  if (!openrouterKey) {
    showError("OpenRouter API key is required.");
    return;
  }

  if (!figmaUrl) {
    showError("Figma frame/node URL is required.");
    return;
  }

  setLoading(true);
  setReviewProgress(3, "Preparing review...");

  let lastStage = "init";

  try {
    setReviewProgress(8, "Saving settings...");
    await persistSettings();

    setReviewProgress(14, "Finding active tab...");
    const activeTab = await getActiveTab();
    if (!activeTab || typeof activeTab.id !== "number") {
      throw new Error("No active tab found.");
    }

    setReviewProgress(22, "Injecting page inspector...");
    await ensureInjected(activeTab.id);
    lastStage = "injected";
    setReviewProgress(28, "Clearing previous overlays...");
    await safeTabMessage(activeTab.id, { action: "clear-overlays" });

    setReviewProgress(36, "Loading Figma node data...");
    const parsedFigma = parseFigmaNodeUrl(figmaUrl);
    const figmaSpec = await fetchFigmaSpec(parsedFigma.fileKey, parsedFigma.nodeId, figmaToken);
    lastStage = "figma-fetched";

    setReviewProgress(47, "Capturing page snapshot...");
    const pageResponse = await tabMessage(activeTab.id, {
      action: "extract-page-spec"
    });
    lastStage = "page-extracted";

    if (!pageResponse || !pageResponse.ok) {
      throw new Error(pageResponse && pageResponse.error
        ? pageResponse.error
        : "Failed to inspect the current page.");
    }

    setReviewProgress(56, "Fingerprinting snapshot...");
    const reviewCacheKey = buildDeterministicReviewCacheKey({
      figmaFileKey: parsedFigma.fileKey,
      figmaNodeId: parsedFigma.nodeId,
      figmaSpec,
      pageSpec: pageResponse.pageSpec,
      pageUrl: pageResponse.pageUrl
    });

    let llmResult = await getCachedDeterministicReview(reviewCacheKey);
    if (llmResult) {
      setReviewProgress(92, "Using cached review result...");
      setApiStatus("Loaded deterministic cached review for unchanged page snapshot.", "info");
    } else {
      setReviewProgress(62, "Comparing Figma and page...");
      startReviewProgressRamp(86, 420);
      llmResult = await reviewWholePageWithOpenRouter({
        openrouterKey,
        figmaSpec,
        pageSpec: pageResponse.pageSpec,
        pageUrl: pageResponse.pageUrl
      });
      stopReviewProgressRamp();
      setReviewProgress(90, "Caching deterministic result...");
      await setCachedDeterministicReview(reviewCacheKey, llmResult);
      setApiStatus("Review computed and cached with deterministic fingerprint.", "info");
    }

    lastStage = "llm-reviewed";

    setReviewProgress(94, "Normalizing issues...");
    setReviewProgress(93, "Cross-checking obvious visual differences...");
    const heuristicReview = detectObviousVisualMismatches({
      figmaSpec,
      pageSpec: pageResponse.pageSpec,
      maxIssues: 56
    });
    const heuristicIssues = Array.isArray(heuristicReview && heuristicReview.issues)
      ? heuristicReview.issues
      : [];

    const mergedIssues = mergeIssueLists(llmResult.issues, heuristicIssues, 110);
    const issues = normalizeAndEnrichIssues(mergedIssues, pageResponse.pageSpec);

    issues.sort(compareIssuesForDisplay);

    const stableMatchScore = computeStableMatchScore({
      llmScore: llmResult && llmResult.matchScore,
      issues,
      diagnostics: heuristicReview && heuristicReview.diagnostics ? heuristicReview.diagnostics : null
    });

    const result = {
      matchScore: stableMatchScore,
      summary: buildReadinessSummary(llmResult.summary || "Full-page review complete.", stableMatchScore),
      issues
    };

    renderResults(result);
    setReviewProgress(97, "Saving review output...");
    await persistReviewResult(result);

    setReviewProgress(99, "Rendering page overlays...");
    await safeTabMessage(activeTab.id, {
      action: "render-overlays",
      issues,
      result
    });
    lastStage = "overlays-rendered";
    setReviewProgress(100, "Review complete.");
  } catch (error) {
    stopReviewProgressRamp();
    const message = error && error.message ? error.message : "Review failed.";
    logError("runReview failed", error, { lastStage });

    if (/valid JSON|did not contain valid JSON|json-normalize|parse/i.test(String(message))) {
      const fallbackResult = {
        matchScore: null,
        summary: "Model output format was unstable for this run. Retry once, or use Test OpenRouter to verify model health.",
        issues: []
      };
      renderResults(fallbackResult);
      await persistReviewResult(fallbackResult);
      setApiStatus("Model output was non-JSON in this run. See popup console logs for details.", "error");
      setReviewProgress(100, "Completed with fallback output.");
      return;
    }

    setReviewProgress(100, "Review failed.");
    showError(message, error);
  } finally {
    setLoading(false);
  }
}

function renderResults(result) {
  const resolvedSummary = buildReadinessSummary(result && result.summary, result && result.matchScore);

  if (refs.matchScore) {
    refs.matchScore.textContent = Number.isFinite(result.matchScore)
      ? `${Math.max(0, Math.min(100, Math.round(result.matchScore)))}% match`
      : "--";
  }

  if (refs.summary) {
    refs.summary.textContent = resolvedSummary || "No summary available.";
  }

  if (!refs.issuesList) {
    return;
  }

  refs.issuesList.innerHTML = "";

  if (!Array.isArray(result.issues) || !result.issues.length) {
    const empty = document.createElement("p");
    empty.className = "issues-empty";
    empty.textContent = "No issues found.";
    refs.issuesList.appendChild(empty);
    return;
  }

  result.issues.forEach((issue, index) => {
    refs.issuesList.appendChild(createIssueCard(issue, index));
  });
}

function buildReadinessSummary(summary, matchScore) {
  const baseSummary = String(summary || "").trim() || "Review complete.";
  const score = Number(matchScore);
  if (!Number.isFinite(score)) {
    return baseSummary;
  }

  if (/good enough to go|ready to go|good to go/i.test(baseSummary)) {
    return baseSummary;
  }

  const rounded = Math.round(score);
  if (rounded >= 85 && rounded <= 90) {
    return `${baseSummary} Good enough to go.`;
  }

  return baseSummary;
}

function computeStableMatchScore({ llmScore, issues, diagnostics }) {
  const normalizedIssues = Array.isArray(issues) ? issues : [];

  let weightedPenalty = 0;
  for (const issue of normalizedIssues) {
    const severity = normalizeSeverity(issue && issue.severity);
    if (severity === "critical") {
      weightedPenalty += 13;
      continue;
    }

    if (severity === "major") {
      weightedPenalty += 6;
      continue;
    }

    weightedPenalty += 2.5;
  }

  const issuePenaltyCap = 88;
  const issueScore = Math.max(0, 100 - Math.min(issuePenaltyCap, weightedPenalty));

  const safeDiagnostics = diagnostics && typeof diagnostics === "object" ? diagnostics : {};
  const totalTextNodes = Math.max(0, Number(safeDiagnostics.totalTextNodes) || 0);
  const matchedTextNodes = Math.max(0, Number(safeDiagnostics.matchedTextNodes) || 0);
  const missingTextNodes = Math.max(0, Number(safeDiagnostics.missingTextNodes) || 0);
  const totalContainerNodes = Math.max(0, Number(safeDiagnostics.totalContainerNodes) || 0);
  const matchedContainerNodes = Math.max(0, Number(safeDiagnostics.matchedContainerNodes) || 0);
  const missingContainerNodes = Math.max(0, Number(safeDiagnostics.missingContainerNodes) || 0);

  const textCoverage = totalTextNodes > 0
    ? Math.max(0, Math.min(1, matchedTextNodes / totalTextNodes))
    : 1;
  const containerCoverage = totalContainerNodes > 0
    ? Math.max(0, Math.min(1, matchedContainerNodes / totalContainerNodes))
    : 1;
  const overallCoverage = (textCoverage * 0.65) + (containerCoverage * 0.35);
  const coverageScore = Math.round(overallCoverage * 100);

  const missingPenalty = Math.min(38, (missingTextNodes * 1.6) + (missingContainerNodes * 2.4));
  let deterministicScore = Math.round((issueScore * 0.58) + (coverageScore * 0.42) - missingPenalty);
  deterministicScore = Math.max(0, Math.min(100, deterministicScore));

  const totalTrackedNodes = totalTextNodes + totalContainerNodes;
  const totalMatchedNodes = matchedTextNodes + matchedContainerNodes;
  if (totalTrackedNodes > 0 && totalMatchedNodes === 0) {
    deterministicScore = Math.min(deterministicScore, 18);
  } else if (overallCoverage < 0.25) {
    deterministicScore = Math.min(deterministicScore, 32);
  } else if (overallCoverage < 0.4) {
    deterministicScore = Math.min(deterministicScore, 52);
  }

  const numericLlmScore = Number(llmScore);
  if (!Number.isFinite(numericLlmScore)) {
    return deterministicScore;
  }

  const boundedLlmScore = Math.max(0, Math.min(100, Math.round(numericLlmScore)));
  const delta = Math.abs(boundedLlmScore - deterministicScore);

  if (delta > 35) {
    return Math.round((deterministicScore * 0.9) + (boundedLlmScore * 0.1));
  }

  if (delta > 20) {
    return Math.round((deterministicScore * 0.8) + (boundedLlmScore * 0.2));
  }

  return Math.round((deterministicScore * 0.7) + (boundedLlmScore * 0.3));
}

function normalizeAndEnrichIssues(rawIssues, pageSpec) {
  const issues = Array.isArray(rawIssues) ? rawIssues : [];
  let lastSelector = "";

  const normalized = issues.map((issue) => {
    const property = String(issue && issue.property ? issue.property : "unknown");
    const figmaValue = String(issue && issue.figmaValue ? issue.figmaValue : "n/a");
    const implementedValue = String(issue && issue.implementedValue ? issue.implementedValue : "n/a");
    const severity = normalizeSeverity(issue && issue.severity);
    const reason = String(issue && issue.reason ? issue.reason : "").trim();
    const incomingFix = String(issue && issue.fix ? issue.fix : "").trim();
    const incomingSelectorRaw = String(issue && issue.selector ? issue.selector : "").trim();
    const propertyKey = toCssPropertyName(property);
    const allowsBroadSelector = isGlobalLayoutProperty(propertyKey);
    const incomingSelector = incomingSelectorRaw
      ? ((allowsBroadSelector || !isTooBroadSelector(incomingSelectorRaw)) ? incomingSelectorRaw : "")
      : "";

    const selector = incomingSelector || inferSelectorForIssue(
      {
        property,
        reason,
        fix: incomingFix,
        figmaValue,
        implementedValue
      },
      pageSpec,
      lastSelector
    );

    if (selector) {
      lastSelector = selector;
    }

    return {
      property,
      figmaValue,
      implementedValue,
      severity,
      reason: reason || "Difference detected.",
      fix: buildFallbackFix(incomingFix, property, figmaValue),
      selector: selector || ""
    };
  });

  const seen = new Set();
  const patternCounts = new Map();
  return normalized.filter((issue) => {
    if (!isActionableMismatchIssue(issue)) {
      return false;
    }

    const key = [
      String(issue.selector || "").trim().toLowerCase(),
      String(issue.property || "").trim().toLowerCase(),
      String(issue.figmaValue || "").trim().toLowerCase(),
      String(issue.implementedValue || "").trim().toLowerCase()
    ].join("|");

    if (seen.has(key)) {
      return false;
    }

    const patternKey = [
      normalizeSelectorPattern(issue.selector),
      String(issue.property || "").trim().toLowerCase(),
      String(issue.figmaValue || "").trim().toLowerCase(),
      String(issue.implementedValue || "").trim().toLowerCase()
    ].join("|");

    const currentPatternCount = Number(patternCounts.get(patternKey) || 0);
    if (currentPatternCount >= MAX_REPEATED_PATTERN_ISSUES) {
      return false;
    }

    patternCounts.set(patternKey, currentPatternCount + 1);
    seen.add(key);
    return true;
  });
}

function isActionableMismatchIssue(issue) {
  if (!issue || typeof issue !== "object") {
    return false;
  }

  const reason = String(issue.reason || "").toLowerCase();
  if (/\b(matches?|matching|same|identical|no\s+difference|no\s+discrepancy)\b/.test(reason)) {
    return false;
  }

  if (isMissingLike(issue.figmaValue) && isMissingLike(issue.implementedValue)) {
    return false;
  }

  if (areEffectivelyEqualValues(issue.figmaValue, issue.implementedValue, issue.property)) {
    return false;
  }

  return true;
}

function isMissingLike(value) {
  const text = String(value || "").trim().toLowerCase();
  return text === "" || /^(n\/a|null|none|unknown|na)$/i.test(text);
}

function areEffectivelyEqualValues(figmaValue, implementedValue, property) {
  const propertyKey = toCssPropertyName(property || "");
  const left = normalizeComparableValue(figmaValue, propertyKey);
  const right = normalizeComparableValue(implementedValue, propertyKey);

  if (!left || !right) {
    return false;
  }

  if (propertyKey.includes("color") && left.kind === "color" && right.kind === "color") {
    return left.text === right.text;
  }

  if (propertyKey === "font-family") {
    const leftFont = normalizeFontFamilyValue(left.text);
    const rightFont = normalizeFontFamilyValue(right.text);
    return Boolean(leftFont && rightFont && leftFont === rightFont);
  }

  if (propertyKey === "font-weight") {
    const leftWeight = normalizeFontWeightValue(left.text);
    const rightWeight = normalizeFontWeightValue(right.text);
    return Boolean(leftWeight && rightWeight && leftWeight === rightWeight);
  }

  if (left.kind === "numeric" && right.kind === "numeric") {
    if (left.unit !== right.unit) {
      return false;
    }
    return Math.abs(left.value - right.value) <= 0.2;
  }

  return left.text === right.text;
}

function normalizeComparableValue(input, propertyKey) {
  const text = String(input || "").trim().toLowerCase();
  if (!text || isMissingLike(text)) {
    return null;
  }

  if (propertyKey && propertyKey.includes("color")) {
    const normalizedColor = normalizeColorValue(text);
    if (normalizedColor) {
      return {
        kind: "color",
        text: normalizedColor
      };
    }
  }

  const normalizedText = text
    .replace(/["']/g, "")
    .replace(/\s*,\s*/g, ",")
    .replace(/\s+/g, " ")
    .trim();

  const numericMatch = normalizedText.match(/^(-?\d+(?:\.\d+)?)\s*([a-z%]+)?$/i);
  if (numericMatch) {
    return {
      kind: "numeric",
      value: Number(numericMatch[1]),
      unit: (numericMatch[2] || "").toLowerCase(),
      text: normalizedText
    };
  }

  return {
    kind: "text",
    text: normalizedText
  };
}

function normalizeColorValue(input) {
  const value = String(input || "").trim().toLowerCase();
  if (!value) {
    return "";
  }

  const hexMatch = value.match(/^#([0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/i);
  if (hexMatch) {
    const hex = hexMatch[1].toLowerCase();
    if (hex.length === 3) {
      return `#${hex[0]}${hex[0]}${hex[1]}${hex[1]}${hex[2]}${hex[2]}ff`;
    }
    if (hex.length === 4) {
      return `#${hex[0]}${hex[0]}${hex[1]}${hex[1]}${hex[2]}${hex[2]}${hex[3]}${hex[3]}`;
    }
    if (hex.length === 6) {
      return `#${hex}ff`;
    }
    return `#${hex}`;
  }

  const rgbMatch = value.match(/^rgba?\(([^)]+)\)$/i);
  if (rgbMatch) {
    const parts = rgbMatch[1].split(",").map((p) => p.trim());
    if (parts.length >= 3) {
      const r = clampColorChannel(Number(parts[0]));
      const g = clampColorChannel(Number(parts[1]));
      const b = clampColorChannel(Number(parts[2]));
      const alphaRaw = parts.length >= 4 ? Number(parts[3]) : 1;
      const a = clampAlpha(alphaRaw);
      return `#${toHex(r)}${toHex(g)}${toHex(b)}${toHex(Math.round(a * 255))}`;
    }
  }

  return "";
}

function clampColorChannel(value) {
  if (!Number.isFinite(value)) {
    return 0;
  }
  return Math.max(0, Math.min(255, Math.round(value)));
}

function clampAlpha(value) {
  if (!Number.isFinite(value)) {
    return 1;
  }
  return Math.max(0, Math.min(1, value));
}

function toHex(value) {
  return Math.max(0, Math.min(255, Number(value) || 0)).toString(16).padStart(2, "0");
}

function normalizeFontFamilyValue(input) {
  const value = String(input || "").trim().toLowerCase();
  if (!value) {
    return "";
  }
  return value.split(",")[0].replace(/["']/g, "").trim();
}

function normalizeFontWeightValue(input) {
  const value = String(input || "").trim().toLowerCase();
  if (!value) {
    return "";
  }

  if (value === "normal") {
    return "400";
  }
  if (value === "bold") {
    return "700";
  }

  const numeric = Number(value);
  if (Number.isFinite(numeric)) {
    return String(Math.round(numeric));
  }

  return value;
}

function inferSelectorForIssue(issue, pageSpec, lastSelector) {
  const candidates = collectPageCandidates(pageSpec);
  if (!candidates.length) {
    return "";
  }

  const propertyKey = toCssPropertyName(issue && issue.property ? issue.property : "");
  const context = `${issue && issue.property ? issue.property : ""} ${issue && issue.reason ? issue.reason : ""} ${issue && issue.fix ? issue.fix : ""}`.toLowerCase();

  const pickFirst = (predicate) => {
    for (const candidate of candidates) {
      if (predicate(candidate)) {
        return candidate.selector;
      }
    }
    return "";
  };

  if (/header|nav|menu|contact|pricing|docs|home/.test(context)) {
    const navLike = pickFirst((candidate) =>
      candidate.tag === "nav"
      || candidate.tag === "header"
      || textIncludesAny(candidate.text, ["home", "docs", "pricing", "contact"])
    );
    if (navLike) {
      return navLike;
    }
  }

  if (/hero|headline|title|h1|ship|confidence/.test(context)) {
    const headingLike = pickFirst((candidate) =>
      candidate.tag === "h1"
      || candidate.tag === "h2"
      || textIncludesAny(candidate.text, ["ship", "confidence", "design"])
    );
    if (headingLike) {
      return headingLike;
    }
  }

  if (/button|cta|trial|components|click|padding-top|padding-bottom/.test(context)) {
    const buttonLike = pickFirst((candidate) =>
      candidate.tag === "button"
      || candidate.role === "button"
      || textIncludesAny(candidate.text, ["start", "trial", "view", "components"])
    );
    if (buttonLike) {
      return buttonLike;
    }
  }

  if (/paragraph|body|description|copy/.test(context)) {
    const paragraphLike = pickFirst((candidate) => candidate.tag === "p");
    if (paragraphLike) {
      return paragraphLike;
    }
  }

  if (/table|row|order|customer|status|date|category|payment/.test(context)) {
    const tableLike = pickFirst((candidate) =>
      candidate.tag === "table"
      || candidate.tag === "tr"
      || candidate.tag === "th"
      || candidate.tag === "td"
      || textIncludesAny(candidate.text, ["order", "customer", "status", "date", "category", "payment"])
    );
    if (tableLike) {
      return tableLike;
    }
  }

  if (["font-size", "font-weight", "line-height", "letter-spacing", "color"].includes(propertyKey)) {
    const textLike = pickFirst((candidate) =>
      ["h1", "h2", "h3", "h4", "h5", "p", "span", "a", "button", "label", "td", "th"].includes(candidate.tag)
      || candidate.role === "button"
    );
    if (textLike) {
      return textLike;
    }
  }

  if (isGlobalLayoutProperty(propertyKey) || /\b(viewport|frame|overall|page\s+width|layout\s+scale|horizontal\s+scaling)\b/.test(context)) {
    const globalSelector = pickGlobalLayoutSelectorFromPage(pageSpec, lastSelector);
    if (globalSelector) {
      return globalSelector;
    }
  }

  if (lastSelector && !isTooBroadSelector(lastSelector)) {
    return lastSelector;
  }

  const genericCandidate = pickFirst((candidate) => Boolean(candidate.text));
  if (genericCandidate) {
    return genericCandidate;
  }

  return "";
}

function collectPageCandidates(pageSpec, options) {
  const includeBroad = Boolean(options && options.includeBroad);
  const landmarks = Array.isArray(pageSpec && pageSpec.landmarks) ? pageSpec.landmarks : [];
  const elements = Array.isArray(pageSpec && pageSpec.elements) ? pageSpec.elements : [];
  const merged = [...landmarks, ...elements];

  const deduped = new Map();
  for (const item of merged) {
    if (!item || !item.selector) {
      continue;
    }

    const selector = String(item.selector).trim();
    if (!selector || deduped.has(selector) || (!includeBroad && isTooBroadSelector(selector))) {
      continue;
    }

    deduped.set(selector, {
      selector,
      tag: String(item.tag || "").toLowerCase(),
      role: item.role ? String(item.role).toLowerCase() : "",
      text: item.text ? String(item.text).toLowerCase() : "",
      priority: Number.isFinite(Number(item.priority)) ? Number(item.priority) : 0
    });
  }

  return Array.from(deduped.values()).sort((a, b) => b.priority - a.priority);
}

function isGlobalLayoutProperty(propertyKey) {
  const value = String(propertyKey || "").trim().toLowerCase();
  return value === "viewport-width"
    || value === "viewport-height"
    || value === "x-position"
    || value === "y-position";
}

function pickGlobalLayoutSelectorFromPage(pageSpec, lastSelector) {
  if (lastSelector) {
    return String(lastSelector);
  }

  const candidates = collectPageCandidates(pageSpec, { includeBroad: true });
  if (!candidates.length) {
    return "body";
  }

  const preferred = candidates.find((candidate) => {
    const selector = String(candidate.selector || "").toLowerCase();
    return selector.includes("#app")
      || selector.includes(".app")
      || selector.includes("dashboard")
      || selector.includes("content")
      || selector.includes("wrapper")
      || candidate.tag === "main";
  });

  if (preferred && preferred.selector) {
    return preferred.selector;
  }

  return String(candidates[0] && candidates[0].selector ? candidates[0].selector : "body");
}

function isTooBroadSelector(selector) {
  const value = String(selector || "").trim().toLowerCase();
  if (!value) {
    return true;
  }

  if (["html", "body", "main", "section", "article", "div", "header", "footer", "nav"].includes(value)) {
    return true;
  }

  if (!/[#.:\[]/.test(value) && value.split(">").length <= 2) {
    return true;
  }

  if (/^([a-z]+\s*>\s*){0,2}[a-z]+$/.test(value)) {
    return true;
  }

  return false;
}

function normalizeSelectorPattern(selector) {
  const value = String(selector || "").trim().toLowerCase();
  if (!value) {
    return "";
  }

  return value
    .replace(/:nth-of-type\(\d+\)/g, ":nth-of-type(*)")
    .replace(/\.(?:[a-z0-9_-]+)/g, ".*")
    .replace(/#[a-z0-9_-]+/g, "#*")
    .replace(/\s+/g, " ");
}

function textIncludesAny(text, words) {
  const value = String(text || "").toLowerCase();
  return words.some((word) => value.includes(String(word).toLowerCase()));
}

function buildFallbackFix(incomingFix, property, figmaValue) {
  const provided = String(incomingFix || "").trim();
  if (provided && !/no\s+fix\s+provided/i.test(provided)) {
    return provided;
  }

  const cssProperty = toCssPropertyName(property);
  const targetValue = normalizeFixValue(figmaValue);

  if (cssProperty && targetValue) {
    return `${cssProperty}: ${targetValue};`;
  }

  if (targetValue) {
    return `/* Manual fix: set ${property} to ${targetValue} on target element */`;
  }

  return "No fix provided.";
}

function normalizeFixValue(value) {
  const text = String(value || "").trim();
  if (!text) {
    return "";
  }

  if (/^(n\/a|null|none|unknown)$/i.test(text)) {
    return "";
  }

  return text;
}

function toCssPropertyName(property) {
  const raw = String(property || "").trim();
  if (!raw) {
    return "";
  }

  if (/[^a-zA-Z0-9_-]/.test(raw)) {
    return "";
  }

  return raw
    .replace(/_/g, "-")
    .replace(/([a-z0-9])([A-Z])/g, "$1-$2")
    .toLowerCase()
    .replace(/^-+/, "");
}

function normalizeStoredReviewResult(input) {
  if (!input || typeof input !== "object") {
    return null;
  }

  const issues = Array.isArray(input.issues)
    ? input.issues.map((issue) => ({
      property: String(issue && issue.property ? issue.property : "unknown"),
      figmaValue: String(issue && issue.figmaValue ? issue.figmaValue : "n/a"),
      implementedValue: String(issue && issue.implementedValue ? issue.implementedValue : "n/a"),
      severity: normalizeSeverity(issue && issue.severity),
      reason: String(issue && issue.reason ? issue.reason : ""),
      fix: buildFallbackFix(String(issue && issue.fix ? issue.fix : ""), String(issue && issue.property ? issue.property : "unknown"), String(issue && issue.figmaValue ? issue.figmaValue : "n/a")),
      selector: String(issue && issue.selector ? issue.selector : "")
    })).filter((issue) => isActionableMismatchIssue(issue))
    : [];

  return {
    matchScore: Number.isFinite(Number(input.matchScore)) ? Number(input.matchScore) : null,
    summary: String(input.summary || "Review complete."),
    issues
  };
}

async function persistReviewResult(result) {
  const normalized = normalizeStoredReviewResult(result);
  if (!normalized) {
    return;
  }

  try {
    await storageSet({
      [STORAGE_KEYS.LAST_REVIEW_RESULT]: normalized
    });
  } catch (error) {
    logError("persistReviewResult failed", error);
  }
}

function createIssueCard(issue, index) {
  const card = document.createElement("article");
  card.className = `issue-card issue-${normalizeSeverity(issue.severity)}`;

  const top = document.createElement("div");
  top.className = "issue-top";

  const property = document.createElement("strong");
  property.textContent = issue.property;

  const badge = document.createElement("span");
  badge.className = `severity-badge severity-${normalizeSeverity(issue.severity)}`;
  badge.textContent = normalizeSeverity(issue.severity).toUpperCase();

  top.appendChild(property);
  top.appendChild(badge);

  const compare = document.createElement("p");
  compare.className = "issue-compare";
  compare.textContent = `Figma: ${issue.figmaValue} | Implemented: ${issue.implementedValue}`;

  const reason = document.createElement("p");
  reason.className = "issue-reason";
  reason.textContent = issue.reason || "Difference detected.";

  const fix = document.createElement("code");
  fix.className = "issue-fix";
  fix.textContent = issue.fix || "No fix suggestion provided.";

  const actions = document.createElement("div");
  actions.className = "issue-actions";

  const copyBtn = document.createElement("button");
  copyBtn.className = "btn btn-secondary btn-small";
  copyBtn.type = "button";
  copyBtn.innerHTML = "<span class=\"clip\" aria-hidden=\"true\">&#128203;</span> Copy";
  copyBtn.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(issue.fix || "");
      const old = copyBtn.innerHTML;
      copyBtn.textContent = "Copied!";
      setTimeout(() => {
        copyBtn.innerHTML = old;
      }, 1000);
    } catch (error) {
      showError("Clipboard write failed in this context.", error);
    }
  });

  const highlightBtn = document.createElement("button");
  highlightBtn.className = "btn btn-ghost btn-small";
  highlightBtn.type = "button";
  highlightBtn.textContent = "Highlight on page";
  highlightBtn.disabled = !issue.selector;
  highlightBtn.addEventListener("click", async () => {
    if (!issue.selector) {
      showError("This issue has no selector returned by the model.");
      return;
    }

    try {
      const tab = await getActiveTab();
      if (!tab || typeof tab.id !== "number") {
        throw new Error("No active tab found.");
      }

      await ensureInjected(tab.id);

      const response = await tabMessage(tab.id, {
        action: "highlight-overlay",
        selector: issue.selector
      });

      if (!response || response.ok !== true) {
        throw new Error(
          response && response.error
            ? String(response.error)
            : "Element could not be highlighted on this page."
        );
      }
    } catch (error) {
      showError(error.message || "Highlight failed.", error);
    }
  });

  const selectorText = document.createElement("p");
  selectorText.className = "issue-selector";
  selectorText.textContent = issue.selector
    ? `Selector: ${issue.selector} (#${index + 1})`
    : `Selector: not provided by model (#${index + 1}). Use property + reason to locate target in page section.`;

  actions.appendChild(copyBtn);
  actions.appendChild(highlightBtn);

  card.appendChild(top);
  card.appendChild(compare);
  card.appendChild(reason);
  card.appendChild(fix);
  card.appendChild(actions);
  card.appendChild(selectorText);

  return card;
}

function setLoading(isLoading) {
  state.isRunning = isLoading;
  if (refs.runReview) {
    refs.runReview.disabled = isLoading;
  }
  if (refs.resetSession) {
    refs.resetSession.disabled = isLoading;
  }

  if (state.reviewProgressHideTimer) {
    window.clearTimeout(state.reviewProgressHideTimer);
    state.reviewProgressHideTimer = null;
  }

  if (!isLoading) {
    stopReviewProgressRamp();
    if (refs.reviewProgress) {
      state.reviewProgressHideTimer = window.setTimeout(() => {
        if (!state.isRunning && refs.reviewProgress) {
          refs.reviewProgress.classList.remove("visible");
          refs.reviewProgress.setAttribute("aria-hidden", "true");
        }
      }, 1400);
    }
  } else if (refs.reviewProgress) {
    refs.reviewProgress.classList.add("visible");
    refs.reviewProgress.setAttribute("aria-hidden", "false");
  }

  if (refs.runReviewLabel) {
    refs.runReviewLabel.textContent = "Run Review";
  }
}

function setReviewProgress(percent, label) {
  const safePercent = Math.max(0, Math.min(100, Math.round(Number(percent) || 0)));
  state.reviewProgressPercent = safePercent;

  if (refs.reviewProgress) {
    refs.reviewProgress.classList.add("visible");
    refs.reviewProgress.setAttribute("aria-hidden", "false");
  }

  if (refs.reviewProgressFill) {
    refs.reviewProgressFill.style.width = `${safePercent}%`;
  }

  if (refs.reviewProgressValue) {
    refs.reviewProgressValue.textContent = `${safePercent}%`;
  }

  if (refs.reviewProgressLabel && label) {
    refs.reviewProgressLabel.textContent = label;
  }

  const track = refs.reviewProgressFill && refs.reviewProgressFill.parentElement
    ? refs.reviewProgressFill.parentElement
    : null;
  if (track) {
    track.setAttribute("aria-valuenow", String(safePercent));
    track.setAttribute("aria-valuetext", String(label || `${safePercent}%`));
  }
}

function startReviewProgressRamp(maxPercent, intervalMs) {
  stopReviewProgressRamp();
  const safeMax = Math.max(0, Math.min(99, Math.round(Number(maxPercent) || 0)));
  const safeInterval = Math.max(200, Number(intervalMs) || 420);

  state.reviewProgressRampTimer = window.setInterval(() => {
    if (!state.isRunning) {
      stopReviewProgressRamp();
      return;
    }

    if (state.reviewProgressPercent >= safeMax) {
      return;
    }

    setReviewProgress(state.reviewProgressPercent + 1, "Analyzing design differences...");
  }, safeInterval);
}

function stopReviewProgressRamp() {
  if (!state.reviewProgressRampTimer) {
    return;
  }

  window.clearInterval(state.reviewProgressRampTimer);
  state.reviewProgressRampTimer = null;
}

function setTestingApi(isTesting) {
  state.isTestingApi = isTesting;
  if (!refs.testOpenrouter) {
    return;
  }

  refs.testOpenrouter.disabled = isTesting;
  refs.testOpenrouter.textContent = isTesting ? "Testing..." : "Test OpenRouter";
}

async function resetSessionHistory() {
  if (state.isRunning || state.isTestingApi) {
    return;
  }

  clearError();
  const confirmed = window.confirm("Clear previous review history and cached results for this extension session?");
  if (!confirmed) {
    return;
  }

  if (refs.resetSession) {
    refs.resetSession.disabled = true;
  }

  try {
    await storageSet({
      [STORAGE_KEYS.LAST_REVIEW_RESULT]: null,
      [STORAGE_KEYS.REVIEW_CACHE]: {}
    });

    renderResults({
      matchScore: null,
      summary: "Run a full-page review to see results.",
      issues: []
    });

    state.reviewProgressPercent = 0;
    if (refs.reviewProgressFill) {
      refs.reviewProgressFill.style.width = "0%";
    }
    if (refs.reviewProgressValue) {
      refs.reviewProgressValue.textContent = "0%";
    }
    if (refs.reviewProgressLabel) {
      refs.reviewProgressLabel.textContent = "Preparing review...";
    }
    if (refs.reviewProgress) {
      refs.reviewProgress.classList.remove("visible");
      refs.reviewProgress.setAttribute("aria-hidden", "true");
    }

    const activeTab = await getActiveTab();
    if (activeTab && typeof activeTab.id === "number") {
      await safeTabMessage(activeTab.id, { action: "clear-overlays" });
    }

    setApiStatus("Session history cleared. Start a fresh review.", "ok");
  } catch (error) {
    showError(error && error.message ? error.message : "Failed to clear session history.", error);
  } finally {
    if (refs.resetSession) {
      refs.resetSession.disabled = false;
    }
  }
}

function setApiStatus(message, tone) {
  if (!refs.apiStatus) {
    return;
  }

  refs.apiStatus.textContent = message || "";
  refs.apiStatus.classList.remove("visible", "status-ok", "status-error", "status-info");

  if (!message) {
    return;
  }

  refs.apiStatus.classList.add("visible");
  if (tone === "ok") {
    refs.apiStatus.classList.add("status-ok");
    return;
  }

  if (tone === "error") {
    refs.apiStatus.classList.add("status-error");
    return;
  }

  refs.apiStatus.classList.add("status-info");
}

async function testOpenRouterConnection() {
  if (state.isTestingApi) {
    return;
  }

  clearError();

  if (!refs.openrouterKey) {
    showError("OpenRouter API field is missing in popup UI.");
    setApiStatus("Popup UI is out of date. Reload the extension.", "error");
    return;
  }

  const openrouterKey = refs.openrouterKey.value.trim();
  if (!openrouterKey) {
    showError("OpenRouter API key is required.");
    setApiStatus("Add your OpenRouter API key before testing.", "error");
    return;
  }

  setTestingApi(true);
  setApiStatus("Testing OpenRouter connection...", "info");

  try {
    await persistSettings();
    await pingOpenRouter(openrouterKey);
    setApiStatus(`Connected. Model ${OPENROUTER_MODEL} is responding.`, "ok");
  } catch (error) {
    showError(error.message || "OpenRouter test failed.", error);
    setApiStatus(error.message || "OpenRouter test failed.", "error");
  } finally {
    setTestingApi(false);
  }
}

function showError(message, error) {
  if (refs.inlineError) {
    refs.inlineError.textContent = message;
    refs.inlineError.classList.add("visible");
  }

  if (error) {
    logError("user-facing error", error, { message });
    return;
  }

  console.error("[AlignAI][popup]", message);
}

function clearError() {
  if (!refs.inlineError) {
    return;
  }

  refs.inlineError.textContent = "";
  refs.inlineError.classList.remove("visible");
}

async function ensureInjected(tabId) {
  try {
    await executeScript(tabId, "content.js");
    await executeScript(tabId, "overlay.js");
  } catch (error) {
    const message = (error && error.message) || "Failed to inject scripts into page.";
    if (message.includes("Cannot access") || message.includes("chrome://") || message.includes("The extensions gallery")) {
      throw new Error("This page cannot be inspected by extensions. Open a regular webpage and try again.");
    }
    throw new Error(message);
  }
}

function parseFigmaNodeUrl(inputUrl) {
  let parsed;
  try {
    parsed = new URL(inputUrl);
  } catch {
    throw new Error("Invalid Figma URL.");
  }

  if (!parsed.hostname.includes("figma.com")) {
    throw new Error("URL must be a Figma link.");
  }

  const pathMatch = parsed.pathname.match(/\/(?:file|design)\/([^/]+)/i);
  if (!pathMatch || !pathMatch[1]) {
    throw new Error("Could not extract file_key from Figma URL.");
  }

  const rawNodeId = parsed.searchParams.get("node-id");
  if (!rawNodeId) {
    throw new Error("Figma URL must include node-id query parameter.");
  }

  let nodeId = decodeURIComponent(rawNodeId).trim();
  if (!nodeId.includes(":") && /^\d+-\d+$/.test(nodeId)) {
    nodeId = nodeId.replace("-", ":");
  }

  return {
    fileKey: pathMatch[1],
    nodeId
  };
}

async function fetchFigmaSpec(fileKey, nodeId, figmaToken) {
  const endpoint = `https://api.figma.com/v1/files/${encodeURIComponent(fileKey)}/nodes?ids=${encodeURIComponent(nodeId)}`;
  const response = await fetch(endpoint, {
    method: "GET",
    headers: {
      "X-Figma-Token": figmaToken
    }
  });

  if (!response.ok) {
    if (response.status === 403) {
      throw new Error("Invalid Figma token or no access to this file");
    }
    const errorText = await safeReadText(response);
    throw new Error(errorText || `Figma API error (${response.status})`);
  }

  const data = await response.json();
  const nodeContainer = data && data.nodes
    ? (data.nodes[nodeId] || Object.values(data.nodes)[0])
    : null;
  const node = nodeContainer ? nodeContainer.document : null;

  if (!node) {
    throw new Error("Node ID not found. Check your Figma URL.");
  }

  const figmaNodes = [];
  collectFigmaNodes(node, figmaNodes, 0, 140);

  return {
    root: buildFigmaNodeSpec(node, 0),
    nodes: figmaNodes,
    nodeCount: figmaNodes.length
  };
}

function collectFigmaNodes(node, output, depth, maxNodes) {
  if (!node || output.length >= maxNodes) {
    return;
  }

  output.push(buildFigmaNodeSpec(node, depth));

  if (!Array.isArray(node.children)) {
    return;
  }

  for (const child of node.children) {
    if (output.length >= maxNodes) {
      break;
    }
    collectFigmaNodes(child, output, depth + 1, maxNodes);
  }
}

function buildFigmaNodeSpec(node, depth) {
  const style = node.style || {};
  const bounds = node.absoluteBoundingBox || {};

  return {
    name: node.name || "",
    type: node.type || "UNKNOWN",
    depth,
    width: px(bounds.width),
    height: px(bounds.height),
    x: px(bounds.x),
    y: px(bounds.y),
    backgroundColor: pickSolidPaintColor(node.fills),
    borderColor: pickSolidPaintColor(node.strokes),
    borderWidth: px(node.strokeWeight),
    borderRadius: px(node.cornerRadius),
    paddingTop: px(node.paddingTop),
    paddingRight: px(node.paddingRight),
    paddingBottom: px(node.paddingBottom),
    paddingLeft: px(node.paddingLeft),
    gap: px(node.itemSpacing),
    text: node.characters || null,
    fontFamily: style.fontFamily || null,
    fontSize: px(style.fontSize),
    fontWeight: style.fontWeight != null ? String(style.fontWeight) : null,
    lineHeight: px(style.lineHeightPx),
    letterSpacing: px(style.letterSpacing)
  };
}

function pickSolidPaintColor(paints) {
  if (!Array.isArray(paints)) {
    return null;
  }

  const solidPaint = paints.find((paint) =>
    paint && paint.type === "SOLID" && paint.visible !== false && paint.color
  );

  if (!solidPaint) {
    return null;
  }

  return figmaColorToHex(solidPaint.color, solidPaint.opacity);
}

function figmaColorToHex(color, opacity) {
  if (!color || typeof color.r !== "number" || typeof color.g !== "number" || typeof color.b !== "number") {
    return null;
  }

  const r = channelToHex(color.r);
  const g = channelToHex(color.g);
  const b = channelToHex(color.b);
  const alpha = typeof opacity === "number" ? Math.max(0, Math.min(1, opacity)) : 1;

  if (alpha < 1) {
    return `#${r}${g}${b}${Math.round(alpha * 255).toString(16).padStart(2, "0")}`;
  }

  return `#${r}${g}${b}`;
}

function channelToHex(unitValue) {
  const clamped = Math.max(0, Math.min(1, unitValue));
  return Math.round(clamped * 255).toString(16).padStart(2, "0");
}

function px(value) {
  if (value === null || value === undefined || value === "") {
    return null;
  }

  const numeric = Number(value);
  if (!Number.isFinite(numeric)) {
    return String(value);
  }

  return `${Math.round(numeric * 100) / 100}px`;
}

async function reviewWholePageWithOpenRouter({ openrouterKey, figmaSpec, pageSpec, pageUrl }) {
  const compactFigma = compactFigmaSpec(figmaSpec);
  const compactPage = compactPageSpec(pageSpec);
  const compactFigmaPayload = JSON.stringify(compactFigma);
  const compactPagePayload = JSON.stringify(compactPage);

  const prompt = `You are a senior UI engineer doing a full-page design accuracy review.

FIGMA DESIGN (ROOT + NODE SNAPSHOT):
${compactFigmaPayload}

IMPLEMENTED PAGE SNAPSHOT (DOM + COMPUTED CSS):
${compactPagePayload}

Current URL: ${pageUrl}

Compare the overall layout and components across the full page. Auto-match Figma nodes to likely DOM elements based on role, text content, size, position, and styles.

Return ONLY valid JSON (no markdown) in this structure:
{
  "matchScore": <number 0-100>,
  "summary": "<one sentence>",
  "issues": [
    {
      "property": "<css property or layout issue>",
      "figmaValue": "<expected value from figma>",
      "implementedValue": "<actual value from dom>",
      "severity": "<critical|major|minor>",
      "reason": "<why this matters>",
      "fix": "<exact css declaration(s) to fix>",
      "selector": "<best css selector for the affected element>"
    }
  ]
}

Rules:
- Provide selector for each issue whenever possible.
- Focus on layout structure, typography, spacing, colors, borders, and sizing.
- Sort issues by severity (critical, major, minor).
- Cover mismatches across major sections (header/nav, hero/content, buttons/inputs, cards/containers).
- Return at most ${REVIEW_SPEED_PROFILE.primaryMaxIssues} issues with highest impact first.
- Do NOT include any item where expected and implemented values match.
- Do NOT include informational notes or confirmations; include only real defects.
- Keep fixes short and directly applicable.`;

  const buildBody = (modelName, userPrompt, maxTokens = REVIEW_SPEED_PROFILE.primaryMaxTokens) => ({
    model: modelName,
    max_tokens: maxTokens,
    temperature: 0,
    top_p: 1,
    response_format: {
      type: "json_object"
    },
    messages: [
      {
        role: "user",
        content: userPrompt
      }
    ]
  });

  const fetchModelText = async (modelName, userPrompt, maxTokens) => {
    const response = await fetch("https://openrouter.ai/api/v1/chat/completions", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Authorization": `Bearer ${openrouterKey}`,
        "HTTP-Referer": "https://alignai.local",
        "X-Title": "AlignAI"
      },
      body: JSON.stringify(buildBody(modelName, userPrompt, maxTokens))
    });

    if (!response.ok) {
      const raw = await safeReadText(response);
      throw new Error(`OpenRouter API error (${modelName}): ${raw || response.statusText}`);
    }

    const payload = await response.json();
    return extractOpenRouterText(payload);
  };

  let rawText = "";
  try {
    rawText = await fetchModelText(OPENROUTER_MODEL, prompt, REVIEW_SPEED_PROFILE.primaryMaxTokens);
  } catch (primaryError) {
    logError("primary-model-request-failed", primaryError, { model: OPENROUTER_MODEL });
    throw primaryError;
  }

  let parsed;
  try {
    parsed = parseLlmJson(rawText);
  } catch (parsePrimaryError) {
    logError("llm-json-parse-failed", parsePrimaryError, {
      model: OPENROUTER_MODEL,
      preview: String(rawText || "").slice(0, 1200)
    });

    const repairedText = await normalizeModelOutputToJson(openrouterKey, rawText);
    try {
      parsed = parseLlmJson(repairedText);
    } catch (repairError) {
      logError("json-normalize-parse-failed", repairError, {
        preview: String(repairedText || "").slice(0, 1200)
      });

      // Last-resort fallback so UI still works.
      return {
        matchScore: null,
        summary: "Review partially completed, but model output could not be parsed. Try again.",
        issues: []
      };
    }
  }

  if (!parsed || typeof parsed !== "object") {
    return {
      matchScore: null,
      summary: "Review partially completed, but model output was not JSON.",
      issues: []
    };
  }

  let issues = Array.isArray(parsed.issues) ? parsed.issues : [];
  const primaryIssueCount = issues.length;
  if (issues.length < REVIEW_SPEED_PROFILE.recoveryIssueThreshold) {
    const recoveredIssues = await recoverSectionIssuesWithOpenRouter({
      compactFigma,
      compactPage,
      pageUrl,
      fetchModelText
    });
    issues = mergeIssueLists(issues, recoveredIssues, REVIEW_SPEED_PROFILE.recoveryMaxMergedIssues);
  }

  console.info("[AlignAI][popup][review-stats]", JSON.stringify({
    primaryIssueCount,
    finalIssueCount: issues.length
  }));

  return {
    matchScore: Number.isFinite(Number(parsed.matchScore)) ? Number(parsed.matchScore) : null,
    summary: String(parsed.summary || "Review complete."),
    issues
  };
}

async function recoverSectionIssuesWithOpenRouter({ compactFigma, compactPage, pageUrl, fetchModelText }) {
  const sections = [
    {
      name: "header-navigation",
      tags: new Set(["header", "nav", "a", "ul", "li"]),
      textPattern: /(home|docs|pricing|contact|alignai)/i
    },
    {
      name: "sidebar-navigation",
      tags: new Set(["aside", "nav", "a", "button", "li"]),
      textPattern: /(dashboard|products|orders|notification|support|logout|settings)/i
    },
    {
      name: "hero-copy-typography",
      tags: new Set(["section", "h1", "h2", "p"]),
      textPattern: /(ship|design|confidence|demo|figma)/i
    },
    {
      name: "metrics-cards",
      tags: new Set(["section", "article", "div", "h1", "h2", "h3", "span", "p"]),
      textPattern: /(total|orders|today|revenue|sales|payment|methods|up from)/i
    },
    {
      name: "chart-visuals",
      tags: new Set(["canvas", "svg", "section", "div", "li", "span"]),
      textPattern: /(chart|graph|bar|wallet|upi|banking|cards|cod)/i
    },
    {
      name: "tables-lists",
      tags: new Set(["table", "thead", "tbody", "tr", "th", "td", "section", "div"]),
      textPattern: /(customer|order id|product|category|date|status|pending|rent|sale)/i
    },
    {
      name: "buttons-controls",
      tags: new Set(["button", "input", "select", "textarea", "label"]),
      textPattern: /(start|trial|view|components|submit|cta)/i
    }
  ];

  const recovered = [];

  const sectionsWithElements = sections
    .map((section) => {
      const pageElements = compactPage.elements.filter((element) => {
        const text = String(element && element.text ? element.text : "");
        return section.tags.has(element.tag) || section.textPattern.test(text);
      }).slice(0, REVIEW_SPEED_PROFILE.sectionPageElements);

      return {
        section,
        pageElements
      };
    })
    .filter((entry) => entry.pageElements.length > 0)
    .sort((left, right) => right.pageElements.length - left.pageElements.length)
    .slice(0, REVIEW_SPEED_PROFILE.recoveryMaxSections);

  if (!sectionsWithElements.length) {
    return [];
  }

  const taskResults = await Promise.all(sectionsWithElements.map(async ({ section, pageElements }) => {
    const figmaNodes = pickSectionFigmaNodes(compactFigma.nodes, pageElements).slice(0, REVIEW_SPEED_PROFILE.sectionFigmaNodes);
    const sectionPrompt = buildSectionReviewPrompt({
      sectionName: section.name,
      figmaRoot: compactFigma.root,
      figmaNodes,
      pageElements,
      pageUrl
    });

    try {
      const sectionText = await withTimeout(
        fetchModelText(OPENROUTER_MODEL, sectionPrompt, REVIEW_SPEED_PROFILE.recoverySectionMaxTokens),
        REVIEW_SPEED_PROFILE.recoverySectionTimeoutMs,
        `section:${section.name}`
      );
      const sectionJson = parseLlmJson(sectionText);
      return Array.isArray(sectionJson && sectionJson.issues) ? sectionJson.issues : [];
    } catch (error) {
      logError("section-review-failed", error, {
        section: section.name
      });
      return [];
    }
  }));

  for (const bucket of taskResults) {
    if (Array.isArray(bucket) && bucket.length) {
      recovered.push(...bucket);
    }
  }

  return mergeIssueLists([], recovered, REVIEW_SPEED_PROFILE.recoveryMaxMergedIssues);
}

function withTimeout(promise, timeoutMs, label) {
  const duration = Number(timeoutMs);
  if (!Number.isFinite(duration) || duration <= 0) {
    return promise;
  }

  let timeoutId;
  const timeoutPromise = new Promise((_, reject) => {
    timeoutId = window.setTimeout(() => {
      reject(new Error(`${label || "operation"} timed out after ${duration}ms`));
    }, duration);
  });

  return Promise.race([promise, timeoutPromise]).finally(() => {
    if (typeof timeoutId === "number") {
      window.clearTimeout(timeoutId);
    }
  });
}

function buildSectionReviewPrompt({ sectionName, figmaRoot, figmaNodes, pageElements, pageUrl }) {
  const figmaPayload = JSON.stringify(figmaNodes || []);
  const pagePayload = JSON.stringify(pageElements || []);

  return [
    "You are a senior UI engineer performing a targeted section review.",
    `Section: ${sectionName}`,
    `Current URL: ${pageUrl}`,
    "",
    "FIGMA ROOT:",
    JSON.stringify(figmaRoot || {}),
    "",
    "FIGMA SECTION CANDIDATES:",
    figmaPayload,
    "",
    "IMPLEMENTED SECTION ELEMENTS:",
    pagePayload,
    "",
    "Return ONLY valid JSON (no markdown) exactly in this format:",
    "{",
    "  \"issues\": [",
    "    {",
    "      \"property\": \"<css property or layout issue>\",",
    "      \"figmaValue\": \"<expected value from figma>\",",
    "      \"implementedValue\": \"<actual value from dom>\",",
    "      \"severity\": \"<critical|major|minor>\",",
    "      \"reason\": \"<why this matters>\",",
    "      \"fix\": \"<exact css declaration(s) to fix>\",",
    "      \"selector\": \"<best css selector for the affected element>\"",
    "    }",
    "  ]",
    "}",
    "",
    "Rules:",
    "- Prioritize actionable mismatches in this section only.",
    "- Provide selectors whenever possible.",
    "- Return only defects. Do NOT include matches or confirmations.",
    "- Return 1-8 issues if clear mismatches exist; otherwise return an empty issues array.",
    "- Keep fixes concise and directly applicable CSS."
  ].join("\n");
}

function pickSectionFigmaNodes(figmaNodes, pageElements) {
  const nodes = Array.isArray(figmaNodes) ? figmaNodes : [];
  const tokens = new Set();

  for (const element of pageElements) {
    const rawText = String(element && element.text ? element.text : "").toLowerCase();
    const words = rawText.split(/[^a-z0-9]+/).filter((word) => word.length >= 4);
    for (const word of words.slice(0, 6)) {
      tokens.add(word);
    }

    const cls = Array.isArray(element && element.classes) ? element.classes : [];
    for (const className of cls.slice(0, 3)) {
      if (className && className.length >= 3) {
        tokens.add(String(className).toLowerCase());
      }
    }
  }

  return nodes
    .map((node) => {
      const haystack = `${node && node.name ? node.name : ""} ${node && node.text ? node.text : ""}`.toLowerCase();
      let score = 0;

      if (node && node.type === "TEXT") {
        score += 3;
      }

      for (const token of tokens) {
        if (token && haystack.includes(token)) {
          score += 5;
        }
      }

      if (node && Number(node.depth) <= 2) {
        score += 1;
      }

      return {
        node,
        score
      };
    })
    .sort((a, b) => b.score - a.score)
    .map((entry) => entry.node);
}

function mergeIssueLists(primaryIssues, secondaryIssues, maxIssues) {
  const output = [];
  const seen = new Set();

  const append = (issues) => {
    for (const issue of issues) {
      if (!issue || typeof issue !== "object") {
        continue;
      }

      const selector = String(issue.selector || "").trim();
      const property = String(issue.property || "").trim().toLowerCase();
      const fix = String(issue.fix || "").trim().toLowerCase();
      const key = `${selector}|${property}|${fix}`;

      if (seen.has(key)) {
        continue;
      }

      seen.add(key);
      output.push(issue);

      if (output.length >= maxIssues) {
        return;
      }
    }
  };

  append(Array.isArray(primaryIssues) ? primaryIssues : []);
  if (output.length >= maxIssues) {
    return output;
  }

  append(Array.isArray(secondaryIssues) ? secondaryIssues : []);
  return output;
}

function buildDeterministicReviewCacheKey({ figmaFileKey, figmaNodeId, figmaSpec, pageSpec, pageUrl }) {
  const signature = {
    v: REVIEW_CACHE_VERSION,
    figmaFileKey: String(figmaFileKey || ""),
    figmaNodeId: String(figmaNodeId || ""),
    pageUrl: canonicalizeReviewUrl(pageUrl),
    figma: buildStableFigmaSignature(figmaSpec),
    page: buildStablePageSignature(pageSpec)
  };

  const payload = stableStringify(signature);
  return `${REVIEW_CACHE_VERSION}_${hashStableString(payload)}`;
}

function buildStableFigmaSignature(figmaSpec) {
  const compact = compactFigmaSpec(figmaSpec || {});
  const nodes = Array.isArray(compact.nodes) ? compact.nodes : [];

  const stableNodes = nodes
    .map((node) => ({
      name: String(node && node.name ? node.name : ""),
      type: String(node && node.type ? node.type : ""),
      depth: Number.isFinite(Number(node && node.depth)) ? Number(node.depth) : 0,
      text: String(node && node.text ? node.text : ""),
      width: normalizeDimensionToken(node && node.width),
      height: normalizeDimensionToken(node && node.height),
      backgroundColor: String(node && node.backgroundColor ? node.backgroundColor : ""),
      borderColor: String(node && node.borderColor ? node.borderColor : ""),
      borderRadius: normalizeDimensionToken(node && node.borderRadius),
      fontFamily: String(node && node.fontFamily ? node.fontFamily : ""),
      fontSize: normalizeDimensionToken(node && node.fontSize),
      fontWeight: String(node && node.fontWeight ? node.fontWeight : ""),
      lineHeight: normalizeDimensionToken(node && node.lineHeight),
      letterSpacing: normalizeDimensionToken(node && node.letterSpacing),
      paddingTop: normalizeDimensionToken(node && node.paddingTop),
      paddingBottom: normalizeDimensionToken(node && node.paddingBottom),
      paddingLeft: normalizeDimensionToken(node && node.paddingLeft),
      paddingRight: normalizeDimensionToken(node && node.paddingRight),
      gap: normalizeDimensionToken(node && node.gap)
    }))
    .sort((left, right) => stableStringify(left).localeCompare(stableStringify(right)))
    .slice(0, 120);

  return {
    root: {
      name: String(compact.root && compact.root.name ? compact.root.name : ""),
      type: String(compact.root && compact.root.type ? compact.root.type : ""),
      width: normalizeDimensionToken(compact.root && compact.root.width),
      height: normalizeDimensionToken(compact.root && compact.root.height),
      backgroundColor: String(compact.root && compact.root.backgroundColor ? compact.root.backgroundColor : "")
    },
    nodes: stableNodes
  };
}

function buildStablePageSignature(pageSpec) {
  const compact = compactPageSpec(pageSpec || {});
  const landmarks = Array.isArray(compact.landmarks) ? compact.landmarks : [];
  const elements = Array.isArray(compact.elements) ? compact.elements : [];

  const stableSort = (left, right) => {
    const leftKey = `${left.selector}|${left.tag}|${left.id}|${left.width}|${left.height}`;
    const rightKey = `${right.selector}|${right.tag}|${right.id}|${right.width}|${right.height}`;
    return leftKey.localeCompare(rightKey);
  };

  return {
    viewport: compact && compact.viewport ? compact.viewport : null,
    landmarks: landmarks
      .map(normalizeStableElementSignature)
      .sort(stableSort)
      .slice(0, 70),
    elements: elements
      .map(normalizeStableElementSignature)
      .sort(stableSort)
      .slice(0, 200)
  };
}

function normalizeStableElementSignature(element) {
  const styles = element && element.styles ? element.styles : {};
  return {
    selector: String(element && element.selector ? element.selector : ""),
    tag: String(element && element.tag ? element.tag : ""),
    role: String(element && element.role ? element.role : ""),
    id: String(element && element.id ? element.id : ""),
    classes: Array.isArray(element && element.classes)
      ? element.classes.slice(0, 6).map((item) => String(item))
      : [],
    width: normalizeDimensionToken(element && element.width),
    height: normalizeDimensionToken(element && element.height),
    priority: Number.isFinite(Number(element && element.priority)) ? Number(element.priority) : 0,
    styles: {
      display: String(styles.display || ""),
      position: String(styles.position || ""),
      color: String(styles.color || ""),
      backgroundColor: String(styles.backgroundColor || ""),
      fontSize: normalizeDimensionToken(styles.fontSize),
      fontFamily: String(styles.fontFamily || ""),
      fontWeight: String(styles.fontWeight || ""),
      lineHeight: normalizeDimensionToken(styles.lineHeight),
      letterSpacing: normalizeDimensionToken(styles.letterSpacing),
      textAlign: String(styles.textAlign || ""),
      textTransform: String(styles.textTransform || ""),
      marginTop: normalizeDimensionToken(styles.marginTop),
      marginRight: normalizeDimensionToken(styles.marginRight),
      marginBottom: normalizeDimensionToken(styles.marginBottom),
      marginLeft: normalizeDimensionToken(styles.marginLeft),
      paddingTop: normalizeDimensionToken(styles.paddingTop),
      paddingRight: normalizeDimensionToken(styles.paddingRight),
      paddingBottom: normalizeDimensionToken(styles.paddingBottom),
      paddingLeft: normalizeDimensionToken(styles.paddingLeft),
      gap: normalizeDimensionToken(styles.gap),
      justifyContent: String(styles.justifyContent || ""),
      alignItems: String(styles.alignItems || ""),
      borderRadius: normalizeDimensionToken(styles.borderRadius),
      borderWidth: normalizeDimensionToken(styles.borderWidth),
      borderColor: String(styles.borderColor || ""),
      boxShadow: String(styles.boxShadow || "")
    }
  };
}

function normalizeDimensionToken(value) {
  const text = String(value || "").trim().toLowerCase();
  if (!text) {
    return "";
  }

  const pxMatch = text.match(/^(-?\d+(?:\.\d+)?)px$/);
  if (!pxMatch) {
    return text;
  }

  const numeric = Number(pxMatch[1]);
  if (!Number.isFinite(numeric)) {
    return text;
  }

  return `${Math.round(numeric * 10) / 10}px`;
}

function canonicalizeReviewUrl(inputUrl) {
  try {
    const parsed = new URL(String(inputUrl || ""));
    return `${parsed.origin}${parsed.pathname}`;
  } catch {
    return String(inputUrl || "");
  }
}

function stableStringify(value) {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }

  if (Array.isArray(value)) {
    return `[${value.map((item) => stableStringify(item)).join(",")}]`;
  }

  const keys = Object.keys(value).sort();
  return `{${keys.map((key) => `${JSON.stringify(key)}:${stableStringify(value[key])}`).join(",")}}`;
}

function hashStableString(input) {
  let hash = 2166136261;
  const text = String(input || "");

  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash += (hash << 1) + (hash << 4) + (hash << 7) + (hash << 8) + (hash << 24);
    hash >>>= 0;
  }

  return hash.toString(16).padStart(8, "0");
}

async function getCachedDeterministicReview(cacheKey) {
  if (!cacheKey) {
    return null;
  }

  try {
    const saved = await storageGet([STORAGE_KEYS.REVIEW_CACHE]);
    const cache = saved && typeof saved[STORAGE_KEYS.REVIEW_CACHE] === "object"
      ? saved[STORAGE_KEYS.REVIEW_CACHE]
      : null;

    if (!cache) {
      return null;
    }

    const entry = cache[cacheKey];
    if (!entry || typeof entry !== "object") {
      return null;
    }

    return normalizeCachedReviewResult(entry.result);
  } catch (error) {
    logError("getCachedDeterministicReview failed", error, { cacheKey });
    return null;
  }
}

async function setCachedDeterministicReview(cacheKey, result) {
  if (!cacheKey) {
    return;
  }

  const normalizedResult = normalizeCachedReviewResult(result);
  if (!normalizedResult) {
    return;
  }

  try {
    const saved = await storageGet([STORAGE_KEYS.REVIEW_CACHE]);
    const cache = saved && typeof saved[STORAGE_KEYS.REVIEW_CACHE] === "object"
      ? saved[STORAGE_KEYS.REVIEW_CACHE]
      : {};

    const nextCache = {
      ...cache,
      [cacheKey]: {
        updatedAt: Date.now(),
        result: normalizedResult
      }
    };

    const limitedEntries = Object.entries(nextCache)
      .sort((left, right) => {
        const leftTs = Number(left[1] && left[1].updatedAt ? left[1].updatedAt : 0);
        const rightTs = Number(right[1] && right[1].updatedAt ? right[1].updatedAt : 0);
        return rightTs - leftTs;
      })
      .slice(0, 40);

    const limitedCache = {};
    for (const [key, value] of limitedEntries) {
      limitedCache[key] = value;
    }

    await storageSet({
      [STORAGE_KEYS.REVIEW_CACHE]: limitedCache
    });
  } catch (error) {
    logError("setCachedDeterministicReview failed", error, { cacheKey });
  }
}

function normalizeCachedReviewResult(input) {
  if (!input || typeof input !== "object") {
    return null;
  }

  const issues = Array.isArray(input.issues)
    ? input.issues.map((issue) => ({
      property: String(issue && issue.property ? issue.property : "unknown"),
      figmaValue: String(issue && issue.figmaValue ? issue.figmaValue : "n/a"),
      implementedValue: String(issue && issue.implementedValue ? issue.implementedValue : "n/a"),
      severity: normalizeSeverity(issue && issue.severity),
      reason: String(issue && issue.reason ? issue.reason : ""),
      fix: String(issue && issue.fix ? issue.fix : ""),
      selector: String(issue && issue.selector ? issue.selector : "")
    }))
    : [];

  return {
    matchScore: Number.isFinite(Number(input.matchScore)) ? Number(input.matchScore) : null,
    summary: String(input.summary || "Review complete."),
    issues
  };
}

function compactFigmaSpec(figmaSpec) {
  const root = figmaSpec && figmaSpec.root ? figmaSpec.root : {};
  const nodes = Array.isArray(figmaSpec && figmaSpec.nodes) ? figmaSpec.nodes : [];

  return {
    root: {
      name: root.name || "",
      type: root.type || "UNKNOWN",
      width: root.width || null,
      height: root.height || null,
      backgroundColor: root.backgroundColor || null
    },
    nodes: nodes.slice(0, 120).map((node) => ({
      name: node.name || "",
      type: node.type || "UNKNOWN",
      depth: node.depth || 0,
      text: node.text || null,
      width: node.width || null,
      height: node.height || null,
      backgroundColor: node.backgroundColor || null,
      borderColor: node.borderColor || null,
      borderRadius: node.borderRadius || null,
      fontFamily: node.fontFamily || null,
      fontSize: node.fontSize || null,
      fontWeight: node.fontWeight || null,
      lineHeight: node.lineHeight || null,
      letterSpacing: node.letterSpacing || null,
      paddingTop: node.paddingTop || null,
      paddingBottom: node.paddingBottom || null,
      paddingLeft: node.paddingLeft || null,
      paddingRight: node.paddingRight || null,
      gap: node.gap || null
    }))
  };
}

function compactPageSpec(pageSpec) {
  const landmarks = Array.isArray(pageSpec && pageSpec.landmarks) ? pageSpec.landmarks : [];
  const elements = Array.isArray(pageSpec && pageSpec.elements) ? pageSpec.elements : [];

  const compactElement = (element) => ({
    selector: element.selector || "",
    tag: element.tag || "",
    role: element.role || null,
    ariaLabel: element.ariaLabel || null,
    id: element.id || null,
    classes: Array.isArray(element.classes) ? element.classes.slice(0, 6) : [],
    text: element.text || null,
    width: element.width || null,
    height: element.height || null,
    x: element.x || null,
    y: element.y || null,
    priority: Number.isFinite(Number(element.priority)) ? Number(element.priority) : null,
    styles: {
      display: element.styles && element.styles.display ? element.styles.display : null,
      position: element.styles && element.styles.position ? element.styles.position : null,
      color: element.styles && element.styles.color ? element.styles.color : null,
      backgroundColor: element.styles && element.styles.backgroundColor ? element.styles.backgroundColor : null,
      fontSize: element.styles && element.styles.fontSize ? element.styles.fontSize : null,
      fontFamily: element.styles && element.styles.fontFamily ? element.styles.fontFamily : null,
      fontWeight: element.styles && element.styles.fontWeight ? element.styles.fontWeight : null,
      lineHeight: element.styles && element.styles.lineHeight ? element.styles.lineHeight : null,
      letterSpacing: element.styles && element.styles.letterSpacing ? element.styles.letterSpacing : null,
      textAlign: element.styles && element.styles.textAlign ? element.styles.textAlign : null,
      textTransform: element.styles && element.styles.textTransform ? element.styles.textTransform : null,
      marginTop: element.styles && element.styles.marginTop ? element.styles.marginTop : null,
      marginRight: element.styles && element.styles.marginRight ? element.styles.marginRight : null,
      marginBottom: element.styles && element.styles.marginBottom ? element.styles.marginBottom : null,
      marginLeft: element.styles && element.styles.marginLeft ? element.styles.marginLeft : null,
      paddingTop: element.styles && element.styles.paddingTop ? element.styles.paddingTop : null,
      paddingRight: element.styles && element.styles.paddingRight ? element.styles.paddingRight : null,
      paddingBottom: element.styles && element.styles.paddingBottom ? element.styles.paddingBottom : null,
      paddingLeft: element.styles && element.styles.paddingLeft ? element.styles.paddingLeft : null,
      gap: element.styles && element.styles.gap ? element.styles.gap : null,
      justifyContent: element.styles && element.styles.justifyContent ? element.styles.justifyContent : null,
      alignItems: element.styles && element.styles.alignItems ? element.styles.alignItems : null,
      borderRadius: element.styles && element.styles.borderRadius ? element.styles.borderRadius : null,
      borderWidth: element.styles && element.styles.borderWidth ? element.styles.borderWidth : null,
      borderColor: element.styles && element.styles.borderColor ? element.styles.borderColor : null,
      boxShadow: element.styles && element.styles.boxShadow ? element.styles.boxShadow : null
    }
  });

  return {
    title: pageSpec && pageSpec.title ? pageSpec.title : "",
    viewport: pageSpec && pageSpec.viewport ? pageSpec.viewport : null,
    elementCount: elements.length,
    landmarks: landmarks.slice(0, 55).map(compactElement),
    elements: elements.slice(0, 190).map(compactElement)
  };
}

function detectObviousVisualMismatches({ figmaSpec, pageSpec, maxIssues = 56 }) {
  const figmaNodes = Array.isArray(figmaSpec && figmaSpec.nodes) ? figmaSpec.nodes : [];
  const pageElements = Array.isArray(pageSpec && pageSpec.elements) ? pageSpec.elements : [];
  const figmaRootWidth = parseDimensionNumber(figmaSpec && figmaSpec.root && figmaSpec.root.width);
  const figmaRootHeight = parseDimensionNumber(figmaSpec && figmaSpec.root && figmaSpec.root.height);
  const viewportWidth = parseDimensionNumber(pageSpec && pageSpec.viewport && pageSpec.viewport.width);
  const viewportHeight = parseDimensionNumber(pageSpec && pageSpec.viewport && pageSpec.viewport.height);
  const diagnostics = {
    totalTextNodes: 0,
    matchedTextNodes: 0,
    missingTextNodes: 0,
    totalContainerNodes: 0,
    matchedContainerNodes: 0,
    missingContainerNodes: 0,
    generatedIssues: 0
  };

  const figmaTextNodes = figmaNodes
    .filter((node) => node && node.type === "TEXT" && typeof node.text === "string" && node.text.trim())
    .map((node) => ({
      text: String(node.text || "").trim(),
      normalizedText: normalizeTextForVisualMatch(node.text),
      fontSize: String(node.fontSize || "").trim(),
      fontWeight: String(node.fontWeight || "").trim(),
      lineHeight: String(node.lineHeight || "").trim(),
      letterSpacing: String(node.letterSpacing || "").trim(),
      color: String(node.backgroundColor || "").trim(),
      x: String(node.x || "").trim(),
      y: String(node.y || "").trim(),
      depth: Number.isFinite(Number(node.depth)) ? Number(node.depth) : 99
    }))
    .filter((node) => node.normalizedText);

  const pageTextCandidates = pageElements
    .filter((element) => element && element.selector && element.styles && typeof element.text === "string" && element.text.trim())
    .map((element) => ({
      selector: String(element.selector || "").trim(),
      text: String(element.text || "").trim(),
      normalizedText: normalizeTextForVisualMatch(element.text),
      priority: Number.isFinite(Number(element.priority)) ? Number(element.priority) : 0,
      x: String(element.x || "").trim(),
      y: String(element.y || "").trim(),
      styles: element.styles || {}
    }))
    .filter((element) => element.selector && element.normalizedText)
    .sort((left, right) => right.priority - left.priority);

  const pageByNormalizedText = new Map();
  for (const candidate of pageTextCandidates) {
    if (!pageByNormalizedText.has(candidate.normalizedText)) {
      pageByNormalizedText.set(candidate.normalizedText, []);
    }
    pageByNormalizedText.get(candidate.normalizedText).push(candidate);
  }

  const output = [];
  const seen = new Set();
  const textSelectorUsage = new Map();

  const pushIssue = (issue) => {
    if (!issue || typeof issue !== "object") {
      return;
    }

    const key = [
      String(issue.selector || "").toLowerCase(),
      String(issue.property || "").toLowerCase(),
      String(issue.figmaValue || "").toLowerCase(),
      String(issue.implementedValue || "").toLowerCase()
    ].join("|");

    if (seen.has(key)) {
      return;
    }

    seen.add(key);
    output.push(issue);
  };

  appendGlobalLayoutIssues({
    output,
    pushIssue,
    maxIssues,
    selector: pickGlobalLayoutSelector(pageElements),
    figmaRootWidth,
    figmaRootHeight,
    viewportWidth,
    viewportHeight
  });

  const sortedFigmaTextNodes = figmaTextNodes
    .slice()
    .sort((left, right) => {
      if (left.depth !== right.depth) {
        return left.depth - right.depth;
      }
      return right.normalizedText.length - left.normalizedText.length;
    });

  diagnostics.totalTextNodes = sortedFigmaTextNodes.length;
  let missingTextIssuesEmitted = 0;
  const maxMissingTextIssues = Math.min(14, Math.max(6, Math.round(maxIssues * 0.28)));

  for (const figmaNode of sortedFigmaTextNodes) {
    if (output.length >= maxIssues) {
      break;
    }

    const matchedPage = matchPageCandidateByText(figmaNode.normalizedText, pageByNormalizedText, pageTextCandidates, textSelectorUsage);
    if (!matchedPage) {
      diagnostics.missingTextNodes += 1;
      if (missingTextIssuesEmitted < maxMissingTextIssues) {
        appendMissingFigmaIssue({
          output,
          pushIssue,
          maxIssues,
          property: "missing-text-element",
          figmaValue: figmaNode.text,
          severity: "major",
          reason: "Text element exists in Figma but could not be matched on the webpage."
        });
        missingTextIssuesEmitted += 1;
      }
      continue;
    }

    diagnostics.matchedTextNodes += 1;

    const styles = matchedPage.styles || {};

    appendTextStyleIssue({
      output,
      pushIssue,
      maxIssues,
      selector: matchedPage.selector,
      property: "font-size",
      figmaValue: figmaNode.fontSize,
      implementedValue: styles.fontSize,
      severity: "major",
      reason: "Visible text size differs from Figma on matched content."
    });

    appendTextStyleIssue({
      output,
      pushIssue,
      maxIssues,
      selector: matchedPage.selector,
      property: "font-weight",
      figmaValue: figmaNode.fontWeight,
      implementedValue: styles.fontWeight,
      severity: "major",
      reason: "Visible text weight differs from Figma on matched content."
    });

    appendTextStyleIssue({
      output,
      pushIssue,
      maxIssues,
      selector: matchedPage.selector,
      property: "line-height",
      figmaValue: figmaNode.lineHeight,
      implementedValue: styles.lineHeight,
      severity: "minor",
      reason: "Visible text line-height differs from Figma on matched content."
    });

    appendTextStyleIssue({
      output,
      pushIssue,
      maxIssues,
      selector: matchedPage.selector,
      property: "letter-spacing",
      figmaValue: figmaNode.letterSpacing,
      implementedValue: styles.letterSpacing,
      severity: "minor",
      reason: "Visible text letter spacing differs from Figma on matched content."
    });

    appendTextStyleIssue({
      output,
      pushIssue,
      maxIssues,
      selector: matchedPage.selector,
      property: "color",
      figmaValue: figmaNode.color,
      implementedValue: styles.color,
      severity: "major",
      reason: "Visible text color differs from Figma on matched content."
    });

    appendPositionIssue({
      output,
      pushIssue,
      maxIssues,
      selector: matchedPage.selector,
      property: "x-position",
      figmaValue: figmaNode.x,
      implementedValue: matchedPage.x,
      figmaRootSize: figmaRootWidth,
      pageRootSize: viewportWidth,
      severity: "minor",
      reason: "Text horizontal placement is visibly offset from Figma."
    });

    appendPositionIssue({
      output,
      pushIssue,
      maxIssues,
      selector: matchedPage.selector,
      property: "y-position",
      figmaValue: figmaNode.y,
      implementedValue: matchedPage.y,
      figmaRootSize: figmaRootHeight,
      pageRootSize: viewportHeight,
      severity: "minor",
      reason: "Text vertical placement is visibly offset from Figma."
    });

    if (output.length >= maxIssues) {
      break;
    }

    incrementSelectorUsage(textSelectorUsage, matchedPage.selector);
  }

  const figmaContainerNodes = figmaNodes
    .filter((node) => {
      if (!node || typeof node !== "object") {
        return false;
      }

      const type = String(node.type || "").toUpperCase();
      if (!["FRAME", "RECTANGLE", "COMPONENT", "INSTANCE"].includes(type)) {
        return false;
      }

      const bg = String(node.backgroundColor || "").trim();
      if (!bg || isTransparentColorValue(bg)) {
        return false;
      }

      const width = parsePixelNumber(node.width);
      const height = parsePixelNumber(node.height);
      if (!Number.isFinite(width) || !Number.isFinite(height)) {
        return false;
      }

      return width >= 30 && height >= 30;
    })
    .map((node) => ({
      name: String(node.name || "").trim(),
      backgroundColor: String(node.backgroundColor || "").trim(),
      borderRadius: String(node.borderRadius || "").trim(),
      x: String(node.x || "").trim(),
      y: String(node.y || "").trim(),
      paddingTop: String(node.paddingTop || "").trim(),
      paddingRight: String(node.paddingRight || "").trim(),
      paddingBottom: String(node.paddingBottom || "").trim(),
      paddingLeft: String(node.paddingLeft || "").trim(),
      gap: String(node.gap || "").trim(),
      width: parsePixelNumber(node.width),
      height: parsePixelNumber(node.height),
      depth: Number.isFinite(Number(node.depth)) ? Number(node.depth) : 99
    }))
    .sort((left, right) => {
      if (left.depth !== right.depth) {
        return left.depth - right.depth;
      }
      return (right.width * right.height) - (left.width * left.height);
    });

  diagnostics.totalContainerNodes = figmaContainerNodes.length;

  const pageContainerCandidates = pageElements
    .filter((element) => {
      const styles = element && element.styles ? element.styles : null;
      if (!element || !element.selector || !styles) {
        return false;
      }

      const width = parsePixelNumber(element.width);
      const height = parsePixelNumber(element.height);
      if (!Number.isFinite(width) || !Number.isFinite(height)) {
        return false;
      }

      const bg = String(styles.backgroundColor || "").trim();
      const hasVisibleBg = Boolean(bg) && !isTransparentColorValue(bg);
      const hasVisibleRadius = Boolean(String(styles.borderRadius || "").trim() && String(styles.borderRadius || "").trim() !== "0px");

      return (hasVisibleBg || hasVisibleRadius) && width >= 24 && height >= 24;
    })
    .map((element) => ({
      selector: String(element.selector || "").trim(),
      tag: String(element.tag || "").toLowerCase(),
      text: String(element.text || "").toLowerCase(),
      priority: Number.isFinite(Number(element.priority)) ? Number(element.priority) : 0,
      x: String(element.x || "").trim(),
      y: String(element.y || "").trim(),
      width: parsePixelNumber(element.width),
      height: parsePixelNumber(element.height),
      backgroundColor: String((element.styles && element.styles.backgroundColor) || "").trim(),
      borderRadius: String((element.styles && element.styles.borderRadius) || "").trim(),
      paddingTop: String((element.styles && element.styles.paddingTop) || "").trim(),
      paddingRight: String((element.styles && element.styles.paddingRight) || "").trim(),
      paddingBottom: String((element.styles && element.styles.paddingBottom) || "").trim(),
      paddingLeft: String((element.styles && element.styles.paddingLeft) || "").trim(),
      marginTop: String((element.styles && element.styles.marginTop) || "").trim(),
      marginBottom: String((element.styles && element.styles.marginBottom) || "").trim(),
      gap: String((element.styles && element.styles.gap) || "").trim()
    }))
    .sort((left, right) => right.priority - left.priority);

  const usedContainerSelectors = new Set(Array.from(textSelectorUsage.keys()));
  let missingContainerIssuesEmitted = 0;
  const maxMissingContainerIssues = Math.min(12, Math.max(4, Math.round(maxIssues * 0.22)));

  for (const figmaContainer of figmaContainerNodes) {
    if (output.length >= maxIssues) {
      break;
    }

    const matchedContainer = pickBestContainerCandidate(figmaContainer, pageContainerCandidates, usedContainerSelectors);
    if (!matchedContainer) {
      diagnostics.missingContainerNodes += 1;
      if (missingContainerIssuesEmitted < maxMissingContainerIssues) {
        appendMissingFigmaIssue({
          output,
          pushIssue,
          maxIssues,
          property: "missing-container-element",
          figmaValue: figmaContainer.name || formatPxValue(figmaContainer.width),
          severity: "major",
          reason: "Container component from Figma could not be found on the webpage layout."
        });
        missingContainerIssuesEmitted += 1;
      }
      continue;
    }

    diagnostics.matchedContainerNodes += 1;

    appendContainerStyleIssue({
      output,
      pushIssue,
      maxIssues,
      selector: matchedContainer.selector,
      property: "background-color",
      figmaValue: figmaContainer.backgroundColor,
      implementedValue: matchedContainer.backgroundColor,
      severity: "major",
      reason: "Visible container background color differs from Figma."
    });

    appendContainerStyleIssue({
      output,
      pushIssue,
      maxIssues,
      selector: matchedContainer.selector,
      property: "border-radius",
      figmaValue: figmaContainer.borderRadius,
      implementedValue: matchedContainer.borderRadius,
      severity: "minor",
      reason: "Visible container corner radius differs from Figma."
    });

    appendContainerStyleIssue({
      output,
      pushIssue,
      maxIssues,
      selector: matchedContainer.selector,
      property: "width",
      figmaValue: formatPxValue(figmaContainer.width),
      implementedValue: formatPxValue(matchedContainer.width),
      severity: "major",
      reason: "Container width differs from Figma and changes visual layout spacing."
    });

    appendContainerStyleIssue({
      output,
      pushIssue,
      maxIssues,
      selector: matchedContainer.selector,
      property: "height",
      figmaValue: formatPxValue(figmaContainer.height),
      implementedValue: formatPxValue(matchedContainer.height),
      severity: "major",
      reason: "Container height differs from Figma and changes visual layout spacing."
    });

    appendContainerStyleIssue({
      output,
      pushIssue,
      maxIssues,
      selector: matchedContainer.selector,
      property: "padding-top",
      figmaValue: figmaContainer.paddingTop,
      implementedValue: matchedContainer.paddingTop,
      severity: "major",
      reason: "Top padding differs from Figma, causing spacing mismatch."
    });

    appendContainerStyleIssue({
      output,
      pushIssue,
      maxIssues,
      selector: matchedContainer.selector,
      property: "padding-right",
      figmaValue: figmaContainer.paddingRight,
      implementedValue: matchedContainer.paddingRight,
      severity: "minor",
      reason: "Right padding differs from Figma, affecting horizontal spacing."
    });

    appendContainerStyleIssue({
      output,
      pushIssue,
      maxIssues,
      selector: matchedContainer.selector,
      property: "padding-bottom",
      figmaValue: figmaContainer.paddingBottom,
      implementedValue: matchedContainer.paddingBottom,
      severity: "major",
      reason: "Bottom padding differs from Figma, causing spacing mismatch."
    });

    appendContainerStyleIssue({
      output,
      pushIssue,
      maxIssues,
      selector: matchedContainer.selector,
      property: "padding-left",
      figmaValue: figmaContainer.paddingLeft,
      implementedValue: matchedContainer.paddingLeft,
      severity: "minor",
      reason: "Left padding differs from Figma, affecting horizontal spacing."
    });

    appendContainerStyleIssue({
      output,
      pushIssue,
      maxIssues,
      selector: matchedContainer.selector,
      property: "gap",
      figmaValue: figmaContainer.gap,
      implementedValue: matchedContainer.gap,
      severity: "major",
      reason: "Element gap differs from Figma, so spacing appears different."
    });

    appendPositionIssue({
      output,
      pushIssue,
      maxIssues,
      selector: matchedContainer.selector,
      property: "x-position",
      figmaValue: figmaContainer.x,
      implementedValue: matchedContainer.x,
      figmaRootSize: figmaRootWidth,
      pageRootSize: viewportWidth,
      severity: "major",
      reason: "Container horizontal placement differs from Figma."
    });

    appendPositionIssue({
      output,
      pushIssue,
      maxIssues,
      selector: matchedContainer.selector,
      property: "y-position",
      figmaValue: figmaContainer.y,
      implementedValue: matchedContainer.y,
      figmaRootSize: figmaRootHeight,
      pageRootSize: viewportHeight,
      severity: "major",
      reason: "Container vertical placement differs from Figma."
    });

    usedContainerSelectors.add(matchedContainer.selector);
  }

  const slicedIssues = output.slice(0, maxIssues);
  diagnostics.generatedIssues = slicedIssues.length;

  return {
    issues: slicedIssues,
    diagnostics
  };
}

function appendGlobalLayoutIssues({
  output,
  pushIssue,
  maxIssues,
  selector,
  figmaRootWidth,
  figmaRootHeight,
  viewportWidth,
  viewportHeight
}) {
  if (output.length >= maxIssues) {
    return;
  }

  const figmaWidth = Number(figmaRootWidth);
  const pageWidth = Number(viewportWidth);
  if (Number.isFinite(figmaWidth) && figmaWidth > 0 && Number.isFinite(pageWidth) && pageWidth > 0) {
    const widthDelta = Math.abs(figmaWidth - pageWidth);
    const widthThreshold = Math.max(64, Math.max(figmaWidth, pageWidth) * 0.09);
    if (widthDelta > widthThreshold) {
      pushIssue({
        property: "viewport-width",
        figmaValue: formatPxValue(figmaWidth),
        implementedValue: formatPxValue(pageWidth),
        severity: "major",
        reason: "Overall page width differs strongly from Figma, so multiple spacing/layout mismatches are expected.",
        fix: "/* Align wrapper/max-width and responsive breakpoints to Figma frame width */",
        selector: selector || ""
      });
    }
  }

  if (output.length >= maxIssues) {
    return;
  }

  const figmaHeight = Number(figmaRootHeight);
  const pageHeight = Number(viewportHeight);
  if (Number.isFinite(figmaHeight) && figmaHeight > 0 && Number.isFinite(pageHeight) && pageHeight > 0) {
    const heightDelta = Math.abs(figmaHeight - pageHeight);
    const heightThreshold = Math.max(80, Math.max(figmaHeight, pageHeight) * 0.12);
    if (heightDelta > heightThreshold) {
      pushIssue({
        property: "viewport-height",
        figmaValue: formatPxValue(figmaHeight),
        implementedValue: formatPxValue(pageHeight),
        severity: "minor",
        reason: "Viewport/frame height differs from Figma and can shift vertical spacing in many sections.",
        fix: "/* Validate page section heights and vertical spacing against Figma frame */",
        selector: selector || ""
      });
    }
  }
}

function pickGlobalLayoutSelector(pageElements) {
  const elements = Array.isArray(pageElements) ? pageElements : [];
  const sorted = elements
    .filter((element) => element && element.selector)
    .slice()
    .sort((left, right) => {
      const leftPriority = Number.isFinite(Number(left.priority)) ? Number(left.priority) : 0;
      const rightPriority = Number.isFinite(Number(right.priority)) ? Number(right.priority) : 0;
      return rightPriority - leftPriority;
    });

  for (const element of sorted) {
    const selector = String(element.selector || "").trim();
    if (selector && !isTooBroadSelector(selector)) {
      return selector;
    }
  }

  return "";
}

function appendTextStyleIssue({ output, pushIssue, maxIssues, selector, property, figmaValue, implementedValue, severity, reason }) {
  if (output.length >= maxIssues) {
    return;
  }

  const expected = String(figmaValue || "").trim();
  const actual = String(implementedValue || "").trim();
  if (!expected || !actual) {
    return;
  }

  if (!hasMeaningfulVisualDifference(property, expected, actual)) {
    return;
  }

  pushIssue({
    property,
    figmaValue: expected,
    implementedValue: actual,
    severity,
    reason,
    fix: `${property}: ${expected};`,
    selector
  });
}

function appendContainerStyleIssue({ output, pushIssue, maxIssues, selector, property, figmaValue, implementedValue, severity, reason }) {
  if (output.length >= maxIssues) {
    return;
  }

  const expected = String(figmaValue || "").trim();
  const actual = String(implementedValue || "").trim();
  if (!expected || !actual) {
    return;
  }

  if (!hasMeaningfulVisualDifference(property, expected, actual)) {
    return;
  }

  pushIssue({
    property,
    figmaValue: expected,
    implementedValue: actual,
    severity,
    reason,
    fix: `${property}: ${expected};`,
    selector
  });
}

function appendMissingFigmaIssue({ output, pushIssue, maxIssues, property, figmaValue, severity, reason }) {
  if (output.length >= maxIssues) {
    return;
  }

  const expected = String(figmaValue || "").trim();
  if (!expected) {
    return;
  }

  pushIssue({
    property: String(property || "missing-element"),
    figmaValue: expected,
    implementedValue: "not found on page",
    severity: normalizeSeverity(severity),
    reason: String(reason || "Figma element not found on webpage."),
    fix: "/* Implement missing Figma element or verify mapping context */",
    selector: ""
  });
}

function appendPositionIssue({
  output,
  pushIssue,
  maxIssues,
  selector,
  property,
  figmaValue,
  implementedValue,
  figmaRootSize,
  pageRootSize,
  severity,
  reason
}) {
  if (output.length >= maxIssues) {
    return;
  }

  const expected = parseDimensionNumber(figmaValue);
  const actual = parseDimensionNumber(implementedValue);
  if (!Number.isFinite(expected) || !Number.isFinite(actual)) {
    return;
  }

  if (!hasMeaningfulPositionDifference({ expected, actual, figmaRootSize, pageRootSize })) {
    return;
  }

  pushIssue({
    property,
    figmaValue: formatPxValue(expected),
    implementedValue: formatPxValue(actual),
    severity,
    reason,
    fix: "/* Adjust layout positioning to align with Figma */",
    selector
  });
}

function hasMeaningfulPositionDifference({ expected, actual, figmaRootSize, pageRootSize }) {
  const expectedRoot = Number(figmaRootSize);
  const actualRoot = Number(pageRootSize);

  if (Number.isFinite(expectedRoot) && expectedRoot > 0 && Number.isFinite(actualRoot) && actualRoot > 0) {
    const expectedRatio = expected / expectedRoot;
    const actualRatio = actual / actualRoot;
    const ratioDiff = Math.abs(expectedRatio - actualRatio);
    const projectedExpected = expectedRatio * actualRoot;
    const pixelDiff = Math.abs(projectedExpected - actual);
    return ratioDiff > 0.045 && pixelDiff > 20;
  }

  return Math.abs(expected - actual) > 32;
}

function pickBestContainerCandidate(figmaContainer, pageCandidates, usedSelectors) {
  if (!figmaContainer || !Array.isArray(pageCandidates) || !pageCandidates.length) {
    return null;
  }

  let best = null;
  let bestScore = Number.NEGATIVE_INFINITY;

  for (const candidate of pageCandidates) {
    if (!candidate || !candidate.selector || usedSelectors.has(candidate.selector)) {
      continue;
    }

    const score = scoreContainerMatch(figmaContainer, candidate);
    if (score > bestScore) {
      bestScore = score;
      best = candidate;
    }
  }

  if (bestScore < 0.25) {
    return null;
  }

  return best;
}

function scoreContainerMatch(figmaContainer, candidate) {
  const figmaArea = Math.max(1, Number(figmaContainer.width) * Number(figmaContainer.height));
  const candidateArea = Math.max(1, Number(candidate.width) * Number(candidate.height));
  const areaRatio = Math.min(figmaArea, candidateArea) / Math.max(figmaArea, candidateArea);

  const widthRatio = Math.min(Math.abs(Number(figmaContainer.width) || 1), Math.abs(Number(candidate.width) || 1))
    / Math.max(Math.abs(Number(figmaContainer.width) || 1), Math.abs(Number(candidate.width) || 1));
  const heightRatio = Math.min(Math.abs(Number(figmaContainer.height) || 1), Math.abs(Number(candidate.height) || 1))
    / Math.max(Math.abs(Number(figmaContainer.height) || 1), Math.abs(Number(candidate.height) || 1));

  let score = (areaRatio * 0.5) + (widthRatio * 0.25) + (heightRatio * 0.25);

  const name = String(figmaContainer.name || "").toLowerCase();
  if (name.includes("button") && candidate.tag === "button") {
    score += 0.2;
  }
  if (name.includes("header") && candidate.tag === "header") {
    score += 0.2;
  }
  if (name.includes("footer") && candidate.tag === "footer") {
    score += 0.2;
  }
  if ((name.includes("card") || name.includes("panel")) && /article|section|div/.test(candidate.tag)) {
    score += 0.15;
  }

  return score;
}

function isTransparentColorValue(input) {
  const normalized = normalizeColorValue(input);
  if (!normalized) {
    const text = String(input || "").trim().toLowerCase();
    return text === "transparent";
  }

  if (normalized.length === 9) {
    return normalized.endsWith("00");
  }

  return false;
}

function hasMeaningfulVisualDifference(property, expected, actual) {
  const prop = String(property || "").toLowerCase();

  if ([
    "width",
    "height",
    "gap",
    "padding-top",
    "padding-right",
    "padding-bottom",
    "padding-left",
    "margin-top",
    "margin-right",
    "margin-bottom",
    "margin-left"
  ].includes(prop)) {
    const expectedValue = parseDimensionNumber(expected);
    const actualValue = parseDimensionNumber(actual);
    if (!Number.isFinite(expectedValue) || !Number.isFinite(actualValue)) {
      return !areEffectivelyEqualValues(expected, actual, property);
    }

    const baseThreshold = (prop === "width" || prop === "height")
      ? Math.max(10, Math.min(60, Math.abs(expectedValue) * 0.12))
      : Math.max(5, Math.min(26, Math.abs(expectedValue) * 0.14));

    return Math.abs(expectedValue - actualValue) > baseThreshold;
  }

  if (prop === "font-size" || prop === "line-height" || prop === "letter-spacing") {
    const expectedPx = parseDimensionNumber(expected);
    const actualPx = parseDimensionNumber(actual);
    if (!Number.isFinite(expectedPx) || !Number.isFinite(actualPx)) {
      return !areEffectivelyEqualValues(expected, actual, property);
    }

    const tolerance = prop === "font-size" ? 0.6 : 0.8;
    return Math.abs(expectedPx - actualPx) > tolerance;
  }

  if (prop === "font-weight") {
    const left = normalizeFontWeightValue(expected);
    const right = normalizeFontWeightValue(actual);
    return Boolean(left && right && left !== right);
  }

  if (prop === "color") {
    const left = normalizeColorValue(expected);
    const right = normalizeColorValue(actual);
    if (!left || !right) {
      return !areEffectivelyEqualValues(expected, actual, property);
    }
    return left !== right;
  }

  if (prop === "background-color") {
    const left = normalizeColorValue(expected);
    const right = normalizeColorValue(actual);
    if (!left || !right) {
      return !areEffectivelyEqualValues(expected, actual, property);
    }
    return left !== right;
  }

  if (prop === "border-radius") {
    const leftPx = parseDimensionNumber(expected);
    const rightPx = parseDimensionNumber(actual);
    if (!Number.isFinite(leftPx) || !Number.isFinite(rightPx)) {
      return !areEffectivelyEqualValues(expected, actual, property);
    }
    return Math.abs(leftPx - rightPx) > 0.8;
  }

  return !areEffectivelyEqualValues(expected, actual, property);
}

function parsePixelNumber(input) {
  return parseDimensionNumber(input);
}

function parseDimensionNumber(input) {
  const text = String(input || "").trim().toLowerCase();
  if (!text) {
    return Number.NaN;
  }

  const match = text.match(/^(-?\d+(?:\.\d+)?)(px|rem|em)?$/);
  if (!match) {
    return Number.NaN;
  }
  const value = Number(match[1]);
  if (!Number.isFinite(value)) {
    return Number.NaN;
  }

  const unit = match[2] || "px";
  if (unit === "rem" || unit === "em") {
    return value * 16;
  }

  return value;
}

function formatPxValue(value) {
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) {
    return "";
  }

  const rounded = Math.round(numeric * 10) / 10;
  return `${rounded}px`;
}

function normalizeTextForVisualMatch(input) {
  const value = String(input || "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .replace(/[^a-z0-9 ]/g, "")
    .trim();

  if (value.length < 3) {
    return "";
  }

  return value;
}

function incrementSelectorUsage(selectorUsageMap, selector) {
  const key = String(selector || "").trim();
  if (!key) {
    return;
  }

  const current = Number(selectorUsageMap.get(key) || 0);
  selectorUsageMap.set(key, current + 1);
}

function getSelectorUsage(selectorUsageMap, selector) {
  const key = String(selector || "").trim();
  if (!key) {
    return 0;
  }
  return Number(selectorUsageMap.get(key) || 0);
}

function computeNormalizedTextSimilarity(left, right) {
  const a = String(left || "").trim();
  const b = String(right || "").trim();
  if (!a || !b) {
    return 0;
  }

  if (a === b) {
    return 1;
  }

  if ((a.includes(b) || b.includes(a)) && Math.min(a.length, b.length) >= 6) {
    return 0.93;
  }

  const tokensA = a.split(" ").filter((token) => token.length >= 3);
  const tokensB = b.split(" ").filter((token) => token.length >= 3);
  if (!tokensA.length || !tokensB.length) {
    return 0;
  }

  const setB = new Set(tokensB);
  let intersection = 0;
  for (const token of tokensA) {
    if (setB.has(token)) {
      intersection += 1;
    }
  }

  const union = new Set([...tokensA, ...tokensB]).size;
  const jaccard = union > 0 ? intersection / union : 0;
  const containment = intersection / Math.max(1, Math.min(tokensA.length, tokensB.length));

  return Math.max(jaccard, containment * 0.92);
}

function matchPageCandidateByText(normalizedText, pageByNormalizedText, pageTextCandidates, selectorUsageMap) {
  if (!normalizedText) {
    return null;
  }

  const maxSelectorReuse = 2;
  const directMatches = pageByNormalizedText.get(normalizedText) || [];

  // Pass 1: prefer unused exact text matches.
  for (const candidate of directMatches) {
    if (getSelectorUsage(selectorUsageMap, candidate.selector) === 0) {
      return candidate;
    }
  }

  // Pass 2: allow exact-text selector reuse to avoid false "missing" on repeated/related text.
  for (const candidate of directMatches) {
    if (getSelectorUsage(selectorUsageMap, candidate.selector) < maxSelectorReuse) {
      return candidate;
    }
  }

  // Pass 3: fuzzy match using normalized token overlap.
  let bestCandidate = null;
  let bestSimilarity = 0;
  for (const candidate of pageTextCandidates) {
    const usage = getSelectorUsage(selectorUsageMap, candidate.selector);
    if (usage >= maxSelectorReuse) {
      continue;
    }

    const similarity = computeNormalizedTextSimilarity(normalizedText, candidate.normalizedText);
    if (similarity < 0.86) {
      continue;
    }

    const priorityBoost = Number.isFinite(Number(candidate.priority)) ? Number(candidate.priority) / 10000 : 0;
    const weighted = similarity + priorityBoost;
    if (weighted > bestSimilarity) {
      bestSimilarity = weighted;
      bestCandidate = candidate;
    }
  }

  if (bestCandidate) {
    return bestCandidate;
  }

  // Fallback: prefix containment for truncated long strings from page snapshots.
  if (normalizedText.length >= 12) {
    const prefix = normalizedText.slice(0, 36);
    for (const candidate of pageTextCandidates) {
      if (getSelectorUsage(selectorUsageMap, candidate.selector) >= maxSelectorReuse) {
        continue;
      }
      if (candidate.normalizedText.startsWith(prefix) || prefix.startsWith(candidate.normalizedText.slice(0, 24))) {
        return candidate;
      }
    }
  }

  return null;
}

async function pingOpenRouter(openrouterKey) {
  const body = {
    model: OPENROUTER_MODEL,
    max_tokens: 60,
    temperature: 0,
    response_format: {
      type: "json_object"
    },
    messages: [
      {
        role: "user",
        content: "Return only valid JSON: {\"ok\": true, \"source\": \"openrouter\"}"
      }
    ]
  };

  const response = await fetch("https://openrouter.ai/api/v1/chat/completions", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Authorization": `Bearer ${openrouterKey}`,
      "HTTP-Referer": "https://alignai.local",
      "X-Title": "AlignAI"
    },
    body: JSON.stringify(body)
  });

  if (!response.ok) {
    const raw = await safeReadText(response);
    throw new Error(`OpenRouter test failed: ${raw || response.statusText}`);
  }

  const payload = await response.json();
  const rawText = extractOpenRouterText(payload);
  const parsed = parseLlmJson(rawText);

  if (!parsed || typeof parsed !== "object") {
    throw new Error("OpenRouter test failed: response did not contain JSON.");
  }
}

function extractOpenRouterText(payload) {
  if (!payload || !Array.isArray(payload.choices) || !payload.choices[0] || !payload.choices[0].message) {
    const apiErrorMessage = payload && payload.error && payload.error.message;
    if (apiErrorMessage) {
      throw new Error(String(apiErrorMessage));
    }
    return "";
  }

  const content = payload.choices[0].message.content;

  if (typeof content === "string") {
    return content.trim();
  }

  if (Array.isArray(content)) {
    return content
      .map((item) => {
        if (typeof item === "string") {
          return item;
        }
        if (item && typeof item.text === "string") {
          return item.text;
        }
        return "";
      })
      .join("\n")
      .trim();
  }

  return "";
}

async function normalizeModelOutputToJson(openrouterKey, rawText) {
  const body = {
    model: OPENROUTER_MODEL,
    max_tokens: 900,
    temperature: 0,
    response_format: {
      type: "json_object"
    },
    messages: [
      {
        role: "user",
        content: [
          "Convert the following model output into strict valid JSON only.",
          "Do not include markdown, comments, or extra text.",
          "If data is missing, keep fields but use empty string or null.",
          "Output must be a single JSON object.",
          "---RAW OUTPUT START---",
          String(rawText || "").slice(0, 12000),
          "---RAW OUTPUT END---"
        ].join("\n")
      }
    ]
  };

  const response = await fetch("https://openrouter.ai/api/v1/chat/completions", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Authorization": `Bearer ${openrouterKey}`,
      "HTTP-Referer": "https://alignai.local",
      "X-Title": "AlignAI"
    },
    body: JSON.stringify(body)
  });

  if (!response.ok) {
    const raw = await safeReadText(response);
    throw new Error(`OpenRouter JSON-normalize failed: ${raw || response.statusText}`);
  }

  const payload = await response.json();
  const text = extractOpenRouterText(payload);
  if (!text) {
    throw new Error("OpenRouter JSON-normalize returned empty content.");
  }

  return text;
}

function parseLlmJson(rawText) {
  const text = String(rawText || "").trim();
  if (!text) {
    throw new Error("OpenRouter returned an empty response.");
  }

  const withoutFences = text
    .replace(/^```json\s*/i, "")
    .replace(/^```\s*/i, "")
    .replace(/\s*```$/, "")
    .trim();

  const balancedObject = extractFirstBalancedJsonObject(withoutFences);
  const autoClosed = autoCloseTruncatedJson(withoutFences);
  const autoClosedBalanced = autoCloseTruncatedJson(balancedObject);
  const candidates = [
    withoutFences,
    balancedObject,
    autoClosed,
    autoClosedBalanced,
    sanitizeJsonLikeString(withoutFences),
    sanitizeJsonLikeString(balancedObject),
    sanitizeJsonLikeString(autoClosed),
    sanitizeJsonLikeString(autoClosedBalanced)
  ].filter(Boolean);

  for (const candidate of candidates) {
    const parsed = tryParseJsonCandidate(candidate);
    if (parsed && typeof parsed === "object") {
      return parsed;
    }
  }

  throw new Error("Model response was not valid JSON.");
}

function autoCloseTruncatedJson(input) {
  const text = String(input || "").trim();
  if (!text) {
    return "";
  }

  let output = "";
  let started = false;
  let inString = false;
  let escaped = false;
  const closingStack = [];

  for (let index = 0; index < text.length; index += 1) {
    const ch = text[index];

    if (!started) {
      if (ch === "{" || ch === "[") {
        started = true;
        output += ch;
        closingStack.push(ch === "{" ? "}" : "]");
      }
      continue;
    }

    output += ch;

    if (inString) {
      if (escaped) {
        escaped = false;
        continue;
      }

      if (ch === "\\") {
        escaped = true;
        continue;
      }

      if (ch === '"') {
        inString = false;
      }
      continue;
    }

    if (ch === '"') {
      inString = true;
      continue;
    }

    if (ch === "{") {
      closingStack.push("}");
      continue;
    }

    if (ch === "[") {
      closingStack.push("]");
      continue;
    }

    if (ch === "}" || ch === "]") {
      const expected = closingStack[closingStack.length - 1];
      if (expected === ch) {
        closingStack.pop();
      }
    }
  }

  if (!started) {
    return "";
  }

  if (inString) {
    output += '"';
  }

  output = output.replace(/:\s*$/, ": null").replace(/,\s*$/, "");

  while (closingStack.length) {
    output = output.replace(/,\s*$/, "");
    output += closingStack.pop();
  }

  return output.trim();
}

function tryParseJsonCandidate(candidate) {
  if (!candidate) {
    return null;
  }

  try {
    const parsed = JSON.parse(candidate);
    if (typeof parsed === "string") {
      try {
        const nested = JSON.parse(parsed);
        if (nested && typeof nested === "object") {
          return Array.isArray(nested) ? nested[0] || null : nested;
        }
      } catch {
        return null;
      }
      return null;
    }

    if (Array.isArray(parsed)) {
      return parsed[0] && typeof parsed[0] === "object" ? parsed[0] : null;
    }

    return parsed && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
}

function extractFirstBalancedJsonObject(input) {
  const text = String(input || "");
  let start = -1;
  let depth = 0;
  let inString = false;
  let escaped = false;

  for (let index = 0; index < text.length; index += 1) {
    const ch = text[index];

    if (inString) {
      if (escaped) {
        escaped = false;
        continue;
      }

      if (ch === "\\") {
        escaped = true;
        continue;
      }

      if (ch === '"') {
        inString = false;
      }
      continue;
    }

    if (ch === '"') {
      inString = true;
      continue;
    }

    if (ch === "{") {
      if (depth === 0) {
        start = index;
      }
      depth += 1;
      continue;
    }

    if (ch === "}") {
      if (depth > 0) {
        depth -= 1;
        if (depth === 0 && start !== -1) {
          return text.slice(start, index + 1).trim();
        }
      }
    }
  }

  return "";
}

function sanitizeJsonLikeString(input) {
  if (!input) {
    return "";
  }

  return String(input)
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/,\s*([}\]])/g, "$1")
    .trim();
}

function normalizeSeverity(input) {
  const value = String(input || "").toLowerCase();
  if (value === "critical" || value === "major" || value === "minor") {
    return value;
  }
  return "minor";
}

function compareIssuesForDisplay(leftIssue, rightIssue) {
  const left = leftIssue || {};
  const right = rightIssue || {};

  const leftRank = SEVERITY_ORDER[normalizeSeverity(left.severity)];
  const rightRank = SEVERITY_ORDER[normalizeSeverity(right.severity)];
  if (leftRank !== rightRank) {
    return leftRank - rightRank;
  }

  const selectorDiff = String(left.selector || "").localeCompare(String(right.selector || ""));
  if (selectorDiff !== 0) {
    return selectorDiff;
  }

  const propertyDiff = String(left.property || "").localeCompare(String(right.property || ""));
  if (propertyDiff !== 0) {
    return propertyDiff;
  }

  const figmaDiff = String(left.figmaValue || "").localeCompare(String(right.figmaValue || ""));
  if (figmaDiff !== 0) {
    return figmaDiff;
  }

  return String(left.implementedValue || "").localeCompare(String(right.implementedValue || ""));
}

async function getActiveTab() {
  const tabs = await tabsQuery({ active: true, currentWindow: true });
  return tabs[0] || null;
}

function executeScript(tabId, file) {
  return new Promise((resolve, reject) => {
    chrome.scripting.executeScript(
      {
        target: { tabId },
        files: [file]
      },
      () => {
        if (chrome.runtime.lastError) {
          reject(new Error(chrome.runtime.lastError.message));
          return;
        }
        resolve();
      }
    );
  });
}

function tabMessage(tabId, message) {
  return new Promise((resolve, reject) => {
    chrome.tabs.sendMessage(tabId, message, (response) => {
      if (chrome.runtime.lastError) {
        reject(new Error(chrome.runtime.lastError.message));
        return;
      }
      resolve(response);
    });
  });
}

async function safeTabMessage(tabId, message) {
  try {
    await tabMessage(tabId, message);
  } catch (error) {
    logError("safeTabMessage failure", error, {
      tabId,
      action: message && message.action ? message.action : "unknown"
    });
  }
  return null;
}

function tabsQuery(queryInfo) {
  return new Promise((resolve, reject) => {
    chrome.tabs.query(queryInfo, (tabs) => {
      if (chrome.runtime.lastError) {
        reject(new Error(chrome.runtime.lastError.message));
        return;
      }
      resolve(tabs || []);
    });
  });
}

function storageGet(keys) {
  return new Promise((resolve, reject) => {
    chrome.storage.local.get(keys, (items) => {
      if (chrome.runtime.lastError) {
        reject(new Error(chrome.runtime.lastError.message));
        return;
      }
      resolve(items || {});
    });
  });
}

function storageSet(items) {
  return new Promise((resolve, reject) => {
    chrome.storage.local.set(items, () => {
      if (chrome.runtime.lastError) {
        reject(new Error(chrome.runtime.lastError.message));
        return;
      }
      resolve();
    });
  });
}

async function safeReadText(response) {
  try {
    return await response.text();
  } catch {
    return "";
  }
}
