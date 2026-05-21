(function initAlignAIOverlayScript() {
  if (window.__alignAIOverlayLoaded) {
    return;
  }
  window.__alignAIOverlayLoaded = true;

  let activeTooltip = null;
  let overlayHost = null;
  let overlayRoot = null;
  let activeClickHighlight = null;
  const BADGE_SIZE = 30;

  function logError(context, error, meta) {
    const normalizedError = error instanceof Error
      ? {
        name: error.name,
        message: error.message,
        stack: error.stack
      }
      : error;

    console.error("[AlignAI][overlay]", {
      context,
      error: normalizedError,
      meta: meta || null
    });
  }

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (!message || typeof message !== "object") {
      return false;
    }

    if (message.action === "render-overlays") {
      renderOverlays({
        issues: Array.isArray(message.issues) ? message.issues : [],
        result: message.result && typeof message.result === "object" ? message.result : null
      })
        .then(() => sendResponse({ ok: true }))
        .catch((error) => {
          logError("render-overlays failed", error, {
            issueCount: Array.isArray(message.issues) ? message.issues.length : 0
          });
          sendResponse({ ok: false, error: error.message });
        });
      return true;
    }

    if (message.action === "clear-overlays") {
      clearOverlays();
      sendResponse({ ok: true });
      return true;
    }

    if (message.action === "highlight-overlay") {
      const result = highlightElementOnPage(message.selector);
      sendResponse(result);
      return true;
    }

    return false;
  });

  async function renderOverlays(payload) {
    const issues = Array.isArray(payload && payload.issues) ? payload.issues : [];
    const reviewResult = normalizeReviewResult(payload && payload.result ? payload.result : null, issues);
    const groupedIssues = groupIssuesBySelector(issues);

    clearOverlays();
    await ensureStyles();

    const root = document.createElement("div");
    root.id = "pp-root-layer";
    root.className = "pp-annotation";
    overlayRoot.appendChild(root);

    const renderTargets = [];
    for (const group of groupedIssues) {
      const element = resolveBestElementBySelector(group.selector);
      if (!element) {
        continue;
      }

      const rect = element.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) {
        continue;
      }

      const docTop = window.scrollY + rect.top;
      const docLeft = window.scrollX + rect.left;

      renderTargets.push({
        group,
        rect,
        docTop,
        docLeft
      });
    }

    renderTargets.sort((a, b) => {
      if (a.docTop !== b.docTop) {
        return a.docTop - b.docTop;
      }
      return a.docLeft - b.docLeft;
    });

    let renderedCount = 0;
    for (const target of renderTargets) {
      const group = target.group;
      const rect = target.rect;
      const docTop = target.docTop;
      const docLeft = target.docLeft;

      renderedCount += 1;

      const marker = document.createElement("div");
      marker.className = `pp-annotation pp-highlight-outline pp-${normalizeSeverity(group.severity)}-outline`;
      marker.setAttribute("data-selector", String(group.selector || ""));
      marker.style.top = `${Math.max(0, docTop)}px`;
      marker.style.left = `${Math.max(0, docLeft)}px`;
      marker.style.width = `${Math.max(1, rect.width)}px`;
      marker.style.height = `${Math.max(1, rect.height)}px`;
      root.appendChild(marker);

      const badge = document.createElement("button");
      badge.type = "button";
      badge.className = `pp-annotation pp-annotation-badge pp-${normalizeSeverity(group.severity)}`;
      const preferredLeft = docLeft + rect.width - Math.round(BADGE_SIZE * 0.35);
      const minLeft = window.scrollX + 8;
      const maxLeft = window.scrollX + window.innerWidth - BADGE_SIZE - 8;
      const clampedLeft = Math.min(
        maxLeft,
        Math.max(minLeft, preferredLeft)
      );

      const preferredTop = docTop - Math.round(BADGE_SIZE * 0.45);
      const minTop = window.scrollY + 8;
      badge.style.top = `${Math.max(minTop, preferredTop)}px`;
      badge.style.left = `${Math.max(minLeft, clampedLeft)}px`;
      badge.textContent = badgeLabel(renderedCount);
      badge.title = `${group.issues.length} issue${group.issues.length === 1 ? "" : "s"} on ${group.selector}`;

      badge.addEventListener("click", (event) => {
        event.stopPropagation();
        toggleTooltip(group, badge);
      });

      root.appendChild(badge);
    }

    renderSideDrawer(reviewResult, renderedCount);
  }

  function clearOverlays() {
    if (activeTooltip) {
      activeTooltip.remove();
      activeTooltip = null;
    }

    if (activeClickHighlight) {
      activeClickHighlight.classList.remove("pp-highlight-active");
      activeClickHighlight = null;
    }

    if (overlayHost) {
      overlayHost.remove();
      overlayHost = null;
      overlayRoot = null;
    }
  }

  async function ensureStyles() {
    const root = ensureOverlayRoot();
    if (root.querySelector("#pp-styles")) {
      return;
    }

    const styleTag = document.createElement("style");
    styleTag.id = "pp-styles";
    styleTag.textContent = defaultOverlayCss();
    root.appendChild(styleTag);
  }

  function ensureOverlayRoot() {
    if (overlayRoot && overlayHost && overlayHost.isConnected) {
      return overlayRoot;
    }

    overlayHost = document.createElement("div");
    overlayHost.id = "pp-host";
    overlayHost.style.all = "initial";

    const mountTarget = document.documentElement || document.body;
    mountTarget.appendChild(overlayHost);

    overlayRoot = overlayHost.attachShadow({ mode: "open" });
    return overlayRoot;
  }

  function renderSideDrawer(result, matchedIssueCount) {
    const drawer = document.createElement("aside");
    drawer.id = "pp-results-drawer";
    drawer.className = "pp-annotation pp-results-drawer pp-closed";

    const toggle = document.createElement("button");
    toggle.id = "pp-side-toggle";
    toggle.type = "button";
    toggle.className = "pp-annotation pp-side-toggle";
    toggle.textContent = ">";
    toggle.title = "Show AlignAI review";

    const header = document.createElement("div");
    header.className = "pp-drawer-header";

    const title = document.createElement("strong");
    title.className = "pp-title";
    title.textContent = "AlignAI Results";

    const count = document.createElement("span");
    count.className = "pp-panel-count";
    const matchText = Number.isFinite(result.matchScore)
      ? `${Math.max(0, Math.min(100, Math.round(result.matchScore)))}% match`
      : "Match unavailable";
    count.textContent = `${matchText} | Issues: ${result.issues.length} | Highlighted: ${matchedIssueCount}`;

    const summary = document.createElement("p");
    summary.className = "pp-panel-summary";
    summary.textContent = result.summary || "Review complete.";

    const list = document.createElement("div");
    list.className = "pp-drawer-list";

    if (!result.issues.length) {
      const empty = document.createElement("p");
      empty.className = "pp-empty";
      empty.textContent = "No issues were returned for this run.";
      list.appendChild(empty);
    } else {
      result.issues.forEach((issue, index) => {
        list.appendChild(createDrawerIssueCard(issue, index));
      });
    }

    const actions = document.createElement("div");
    actions.className = "pp-annotation pp-panel-actions";

    const clearBtn = document.createElement("button");
    clearBtn.type = "button";
    clearBtn.className = "pp-annotation pp-action-btn pp-action-copy";
    clearBtn.textContent = "Clear annotations";
    clearBtn.addEventListener("click", () => {
      clearOverlays();
    });

    const openBtn = document.createElement("button");
    openBtn.type = "button";
    openBtn.className = "pp-annotation pp-action-btn pp-action-copy";
    openBtn.textContent = "Open extension";
    openBtn.addEventListener("click", requestOpenExtensionUi);

    actions.appendChild(clearBtn);
    actions.appendChild(openBtn);

    header.appendChild(title);
    header.appendChild(count);
    header.appendChild(summary);

    drawer.appendChild(header);
    drawer.appendChild(list);
    drawer.appendChild(actions);

    toggle.addEventListener("click", () => {
      const isClosed = drawer.classList.contains("pp-closed");
      drawer.classList.toggle("pp-closed", !isClosed);
      drawer.classList.toggle("pp-open", isClosed);
      toggle.textContent = isClosed ? "<" : ">";
      toggle.title = isClosed ? "Hide AlignAI review" : "Show AlignAI review";
    });

    overlayRoot.appendChild(drawer);
    overlayRoot.appendChild(toggle);
  }

  function createDrawerIssueCard(issue, index) {
    const card = document.createElement("article");
    card.className = `pp-drawer-issue pp-${normalizeSeverity(issue.severity)}`;

    const heading = document.createElement("strong");
    heading.className = "pp-property";
    heading.textContent = `${index + 1}. ${String(issue.property || "issue")}`;

    const compare = document.createElement("p");
    compare.className = "pp-values";
    compare.textContent = `Figma: ${issue.figmaValue || "n/a"} | Implemented: ${issue.implementedValue || "n/a"}`;

    const reason = document.createElement("p");
    reason.className = "pp-reason";
    reason.textContent = String(issue.reason || "Difference detected.");

    const fix = document.createElement("code");
    fix.className = "pp-fix";
    fix.textContent = String(issue.fix || "No fix provided.");

    const actions = document.createElement("div");
    actions.className = "pp-issue-actions";

    const canHighlight = Boolean(resolveBestElementBySelector(issue.selector));

    const highlightBtn = document.createElement("button");
    highlightBtn.type = "button";
    highlightBtn.className = "pp-annotation pp-action-btn pp-action-highlight";
    highlightBtn.textContent = "Highlight";
    highlightBtn.disabled = !canHighlight;
    highlightBtn.title = canHighlight
      ? `Highlight ${issue.selector || "element"} on page`
      : "Cannot highlight — no matching element found on this page";
    highlightBtn.addEventListener("click", () => {
      if (issue.selector) {
        highlightElementOnPage(issue.selector);
      }
    });

    const copyBtn = document.createElement("button");
    copyBtn.type = "button";
    copyBtn.className = "pp-annotation pp-action-btn pp-action-copy";
    copyBtn.textContent = "Copy fix";
    copyBtn.addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText(String(issue.fix || ""));
      } catch (error) {
        logError("drawer copy fix failed", error, {
          selector: issue.selector || null
        });
      }
    });

    actions.appendChild(highlightBtn);
    actions.appendChild(copyBtn);

    card.appendChild(heading);
    card.appendChild(compare);
    card.appendChild(reason);
    card.appendChild(fix);
    card.appendChild(actions);

    // Show a hint below when highlight is unavailable
    if (!canHighlight) {
      const hint = document.createElement("span");
      hint.className = "pp-no-selector-hint";
      hint.textContent = issue.selector
        ? `\u26a0\ufe0f «${issue.selector}\u00bb not found on page`
        : "\u26a0\ufe0f No selector provided by the AI for this issue.";
      card.appendChild(hint);
    }

    return card;
  }

  function requestOpenExtensionUi() {
    chrome.runtime.sendMessage({ action: "open-extension-ui" }, (response) => {
      if (chrome.runtime.lastError) {
        logError("open-extension-ui message failed", new Error(chrome.runtime.lastError.message));
        return;
      }

      if (!response || response.ok !== true) {
        logError("open-extension-ui response failed", new Error("Background failed to open extension UI."), {
          response: response || null
        });
      }
    });
  }

  function normalizeReviewResult(result, fallbackIssues) {
    const safeIssues = Array.isArray(result && result.issues)
      ? result.issues
      : (Array.isArray(fallbackIssues) ? fallbackIssues : []);

    return {
      matchScore: Number.isFinite(Number(result && result.matchScore)) ? Number(result.matchScore) : null,
      summary: result && result.summary ? String(result.summary) : "Review complete.",
      issues: safeIssues.map((issue) => ({
        property: String(issue && issue.property ? issue.property : "issue"),
        figmaValue: String(issue && issue.figmaValue ? issue.figmaValue : "n/a"),
        implementedValue: String(issue && issue.implementedValue ? issue.implementedValue : "n/a"),
        severity: normalizeSeverity(issue && issue.severity),
        reason: String(issue && issue.reason ? issue.reason : ""),
        fix: String(issue && issue.fix ? issue.fix : ""),
        selector: String(issue && issue.selector ? issue.selector : "")
      }))
    };
  }

  function highlightElementOnPage(selector) {
    const element = resolveBestElementBySelector(selector);
    if (!element) {
      return {
        ok: false,
        error: "Element not found on this page. Check selector and rerun review."
      };
    }

    try {
      element.scrollIntoView({
        behavior: "smooth",
        block: "center",
        inline: "nearest"
      });
    } catch {
      // Ignore scroll errors and still attempt highlight.
    }

    window.setTimeout(() => {
      emphasizeExistingHighlight(selector, element);
    }, 180);

    return { ok: true };
  }

  function resolveBestElementBySelector(selector) {
    if (!selector || typeof selector !== "string") {
      return null;
    }

    const selectorVariants = buildSelectorVariants(selector);
    for (const variant of selectorVariants) {
      let candidates = [];
      try {
        candidates = Array.from(document.querySelectorAll(variant));
      } catch {
        continue;
      }

      const visible = candidates.filter((element) => isVisibleElement(element));
      if (!visible.length) {
        continue;
      }

      visible.sort((a, b) => scoreElementForHighlight(b) - scoreElementForHighlight(a));
      return visible[0] || null;
    }

    return null;
  }

  function buildSelectorVariants(selector) {
    const base = String(selector || "").trim();
    if (!base) {
      return [];
    }

    const variants = new Set();
    variants.add(base);

    const withoutPseudoIndex = base
      .replace(/:nth-of-type\(\d+\)/gi, "")
      .replace(/:nth-child\(\d+\)/gi, "")
      .replace(/::?[a-z-]+(\([^)]*\))?/gi, "");

    const normalizedCombinators = withoutPseudoIndex.replace(/\s*>\s*/g, " ").replace(/\s+/g, " ").trim();
    if (normalizedCombinators) {
      variants.add(normalizedCombinators);
    }

    const withoutClasses = normalizedCombinators.replace(/\.[a-z0-9_-]+/gi, "").replace(/\s+/g, " ").trim();
    if (withoutClasses) {
      variants.add(withoutClasses);
    }

    const firstSegment = normalizedCombinators.split(",")[0].trim();
    if (firstSegment) {
      variants.add(firstSegment);
    }

    return Array.from(variants).filter(Boolean);
  }

  function isVisibleElement(element) {
    if (!(element instanceof HTMLElement)) {
      return false;
    }

    const rect = element.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) {
      return false;
    }

    const style = window.getComputedStyle(element);
    if (style.display === "none" || style.visibility === "hidden" || style.opacity === "0") {
      return false;
    }

    return true;
  }

  function scoreElementForHighlight(element) {
    const rect = element.getBoundingClientRect();
    const area = rect.width * rect.height;
    let score = Math.min(120000, area * 0.35);

    if (area > 280000) {
      score -= Math.min(140000, area * 0.12);
    }

    if (area >= 800 && area <= 220000) {
      score += 60000;
    }

    if (rect.top >= 0 && rect.top <= window.innerHeight) {
      score += 450000;
    }

    if (rect.left >= 0 && rect.left <= window.innerWidth) {
      score += 120000;
    }

    if (element.id) {
      score += 30000;
    }

    if (element.classList && element.classList.length) {
      score += 8000;
    }

    const centerX = window.innerWidth / 2;
    const centerY = window.innerHeight / 2;
    const elementCenterX = rect.left + (rect.width / 2);
    const elementCenterY = rect.top + (rect.height / 2);
    const distance = Math.hypot(elementCenterX - centerX, elementCenterY - centerY);
    score -= Math.min(180000, distance * 110);

    return score;
  }

  function emphasizeExistingHighlight(selector, element) {
    if (!(element instanceof HTMLElement) || !overlayRoot) {
      return;
    }

    const marker = resolveHighlightMarker(selector, element);
    if (!marker) {
      return;
    }

    const rect = element.getBoundingClientRect();
    if (rect.width > 0 && rect.height > 0) {
      marker.style.top = `${Math.max(0, window.scrollY + rect.top)}px`;
      marker.style.left = `${Math.max(0, window.scrollX + rect.left)}px`;
      marker.style.width = `${Math.max(1, rect.width)}px`;
      marker.style.height = `${Math.max(1, rect.height)}px`;
    }

    if (activeClickHighlight) {
      activeClickHighlight.classList.remove("pp-highlight-active");
      activeClickHighlight = null;
    }

    marker.classList.add("pp-highlight-active");
    activeClickHighlight = marker;

    window.setTimeout(() => {
      marker.classList.remove("pp-highlight-active");
      if (activeClickHighlight === marker) {
        activeClickHighlight = null;
      }
    }, 1700);
  }

  function resolveHighlightMarker(selector, element) {
    if (!overlayRoot) {
      return null;
    }

    const markers = Array.from(overlayRoot.querySelectorAll(".pp-highlight-outline"));
    if (!markers.length) {
      return null;
    }

    const targetSelector = String(selector || "").trim();
    if (targetSelector) {
      const direct = markers.find((marker) => String(marker.getAttribute("data-selector") || "") === targetSelector);
      if (direct) {
        return direct;
      }
    }

    const rect = element.getBoundingClientRect();
    const targetCx = rect.left + (rect.width / 2);
    const targetCy = rect.top + (rect.height / 2);

    let best = null;
    let bestDistance = Number.POSITIVE_INFINITY;
    for (const marker of markers) {
      const markerRect = marker.getBoundingClientRect();
      const markerCx = markerRect.left + (markerRect.width / 2);
      const markerCy = markerRect.top + (markerRect.height / 2);
      const distance = Math.hypot(markerCx - targetCx, markerCy - targetCy);
      if (distance < bestDistance) {
        bestDistance = distance;
        best = marker;
      }
    }

    return best;
  }

  function toggleTooltip(group, badge) {
    if (activeTooltip) {
      activeTooltip.remove();
      activeTooltip = null;
    }

    const tooltip = document.createElement("div");
    tooltip.className = "pp-annotation pp-tooltip";

    const issues = Array.isArray(group && group.issues) ? group.issues : [];
    const primary = issues[0] || null;

    const property = document.createElement("strong");
    property.className = "pp-tooltip-property";
    property.textContent = issues.length > 1
      ? `${issues.length} issues on ${truncateSelector(group && group.selector ? group.selector : "element")}`
      : String(primary && primary.property ? primary.property : "issue");
    tooltip.appendChild(property);

    if (!issues.length) {
      const empty = document.createElement("div");
      empty.className = "pp-tooltip-diff";

      const figma = document.createElement("span");
      figma.className = "pp-tooltip-figma";
      figma.textContent = "Figma: n/a";

      const dom = document.createElement("span");
      dom.className = "pp-tooltip-dom";
      dom.textContent = "DOM: n/a";

      empty.appendChild(figma);
      empty.appendChild(dom);
      tooltip.appendChild(empty);
    } else if (issues.length === 1) {
      const values = document.createElement("div");
      values.className = "pp-tooltip-diff";

      const figma = document.createElement("span");
      figma.className = "pp-tooltip-figma";
      figma.textContent = `Figma: ${primary.figmaValue || "n/a"}`;

      const dom = document.createElement("span");
      dom.className = "pp-tooltip-dom";
      dom.textContent = `DOM: ${primary.implementedValue || "n/a"}`;

      values.appendChild(figma);
      values.appendChild(dom);

      const fix = document.createElement("code");
      fix.className = "pp-tooltip-fix";
      fix.textContent = String(primary.fix || "No suggested fix.");

      tooltip.appendChild(values);
      tooltip.appendChild(fix);
    } else {
      issues.slice(0, 4).forEach((issue, index) => {
        const item = document.createElement("div");
        item.className = "pp-tooltip-diff";

        const figma = document.createElement("span");
        figma.className = "pp-tooltip-figma";
        figma.textContent = `${index + 1}. ${String(issue.property || "issue")} -> Figma: ${issue.figmaValue || "n/a"}`;

        const dom = document.createElement("span");
        dom.className = "pp-tooltip-dom";
        dom.textContent = `DOM: ${issue.implementedValue || "n/a"}`;

        item.appendChild(figma);
        item.appendChild(dom);
        tooltip.appendChild(item);
      });

      if (issues.length > 4) {
        const more = document.createElement("span");
        more.className = "pp-tooltip-dom";
        more.textContent = `+${issues.length - 4} more issues`;
        tooltip.appendChild(more);
      }

      const selectorText = document.createElement("code");
      selectorText.className = "pp-tooltip-fix";
      selectorText.textContent = `Selector: ${group.selector}`;
      tooltip.appendChild(selectorText);
    }

    overlayRoot.appendChild(tooltip);
    positionTooltipWithinViewport(tooltip, badge.getBoundingClientRect());
    activeTooltip = tooltip;

    setTimeout(() => {
      document.addEventListener("click", dismissTooltipOnce, { once: true });
    }, 0);
  }

  function dismissTooltipOnce(event) {
    if (!activeTooltip) {
      return;
    }

    const clickInsideTooltip = Boolean(
      event
      && typeof event.composedPath === "function"
      && event.composedPath().includes(activeTooltip)
    );

    if (clickInsideTooltip || (event && activeTooltip.contains(event.target))) {
      document.addEventListener("click", dismissTooltipOnce, { once: true });
      return;
    }

    activeTooltip.remove();
    activeTooltip = null;
  }

  function positionTooltipWithinViewport(tooltip, badgeRect) {
    if (!tooltip || !badgeRect) {
      return;
    }

    const margin = 8;
    const width = Math.max(180, Number(tooltip.offsetWidth) || 220);
    const height = Math.max(72, Number(tooltip.offsetHeight) || 120);

    const maxLeft = Math.max(margin, window.innerWidth - width - margin);
    let left = badgeRect.left - Math.round(width * 0.35);
    left = Math.min(maxLeft, Math.max(margin, left));

    let top = badgeRect.top + badgeRect.height + margin;
    const maxTop = Math.max(margin, window.innerHeight - height - margin);

    if (top > maxTop) {
      top = badgeRect.top - height - margin;
    }

    top = Math.min(maxTop, Math.max(margin, top));

    tooltip.style.left = `${left}px`;
    tooltip.style.top = `${top}px`;
  }

  function normalizeSeverity(input) {
    const value = String(input || "").toLowerCase();
    if (value === "critical" || value === "major" || value === "minor") {
      return value;
    }
    return "minor";
  }

  function badgeLabel(index) {
    return String(index);
  }

  function groupIssuesBySelector(issues) {
    const groups = new Map();

    for (const issue of issues) {
      if (!issue || !issue.selector) {
        continue;
      }

      const selector = String(issue.selector).trim();
      if (!selector) {
        continue;
      }

      if (!groups.has(selector)) {
        groups.set(selector, {
          selector,
          severity: normalizeSeverity(issue.severity),
          issues: []
        });
      }

      const group = groups.get(selector);
      group.issues.push(issue);
      if (severityRank(issue.severity) < severityRank(group.severity)) {
        group.severity = normalizeSeverity(issue.severity);
      }
    }

    return Array.from(groups.values());
  }

  function severityRank(input) {
    const value = normalizeSeverity(input);
    if (value === "critical") {
      return 0;
    }
    if (value === "major") {
      return 1;
    }
    return 2;
  }

  function truncateSelector(selector) {
    const value = String(selector || "");
    if (value.length <= 40) {
      return value;
    }
    return `${value.slice(0, 37)}...`;
  }

  function defaultOverlayCss() {
    return [
      "#pp-root-layer {",
      "  position: absolute;",
      "  top: 0;",
      "  left: 0;",
      "  width: 100%;",
      "  height: 100%;",
      "  pointer-events: none;",
      "  z-index: 999997;",
      "}",
      ".pp-annotation-badge {",
      "  position: absolute;",
      "  width: 30px;",
      "  height: 30px;",
      "  border-radius: 50%;",
      "  font-size: 13px;",
      "  font-weight: 700;",
      "  font-family: 'Inter', -apple-system, sans-serif;",
      "  display: flex;",
      "  align-items: center;",
      "  justify-content: center;",
      "  cursor: pointer;",
      "  z-index: 999999;",
      "  color: #ffffff;",
      "  letter-spacing: -0.3px;",
      "  transition: transform 0.15s ease;",
      "  pointer-events: auto;",
      "}",
      ".pp-annotation-badge:hover {",
      "  transform: scale(1.2);",
      "}",
      ".pp-critical {",
      "  background: #ef4444;",
      "}",
      ".pp-major {",
      "  background: #f97316;",
      "}",
      ".pp-minor {",
      "  background: #3b82f6;",
      "}",
      ".pp-highlight-outline {",
      "  position: absolute;",
      "  pointer-events: none;",
      "  z-index: 999998;",
      "  outline: 2.5px solid rgba(59, 130, 246, 0.7) !important;",
      "  outline-offset: 2px !important;",
      "}",
      ".pp-highlight-outline.pp-critical-outline {",
      "  outline-color: rgba(239, 68, 68, 0.7) !important;",
      "}",
      ".pp-highlight-outline.pp-major-outline {",
      "  outline-color: rgba(249, 115, 22, 0.7) !important;",
      "}",
      ".pp-highlight-outline.pp-highlight-active {",
      "  outline: 3px solid rgba(239, 68, 68, 0.95) !important;",
      "  outline-offset: 2px !important;",
      "  background: rgba(239, 68, 68, 0.12);",
      "  animation: pp-click-highlight-pulse 0.9s ease-out 1;",
      "}",
      "@keyframes pp-click-highlight-pulse {",
      "  0% { opacity: 1; transform: scale(1); }",
      "  100% { opacity: 0; transform: scale(1.02); }",
      "}",
      ".pp-tooltip {",
      "  position: fixed;",
      "  background: #0f0f0f;",
      "  color: #e5e5e5;",
      "  padding: 10px 13px;",
      "  border-radius: 6px;",
      "  font-size: 11.5px;",
      "  font-family: 'Inter', -apple-system, sans-serif;",
      "  max-width: 220px;",
      "  max-height: calc(100vh - 16px);",
      "  overflow: auto;",
      "  z-index: 9999999;",
      "  line-height: 1.5;",
      "  border: 1px solid #2a2a2a;",
      "}",
      ".pp-tooltip {",
      "  scrollbar-width: thin;",
      "  scrollbar-color: #4a4a4a #1a1a1a;",
      "}",
      ".pp-tooltip::-webkit-scrollbar {",
      "  width: 8px;",
      "}",
      ".pp-tooltip::-webkit-scrollbar-track {",
      "  background: #1a1a1a;",
      "  border-radius: 999px;",
      "}",
      ".pp-tooltip::-webkit-scrollbar-thumb {",
      "  background: #4a4a4a;",
      "  border-radius: 999px;",
      "  border: 2px solid #0f0f0f;",
      "}",
      ".pp-tooltip::-webkit-scrollbar-thumb:hover {",
      "  background: #636363;",
      "}",
      ".pp-tooltip-property {",
      "  font-weight: 600;",
      "  color: #ffffff;",
      "  margin-bottom: 4px;",
      "}",
      ".pp-tooltip-diff {",
      "  display: flex;",
      "  flex-direction: column;",
      "  gap: 2px;",
      "  margin-bottom: 6px;",
      "}",
      ".pp-tooltip-figma {",
      "  color: #22c55e;",
      "  font-size: 11px;",
      "}",
      ".pp-tooltip-dom {",
      "  color: #ef4444;",
      "  font-size: 11px;",
      "}",
      ".pp-tooltip-fix {",
      "  font-family: 'JetBrains Mono', 'Fira Code', monospace;",
      "  font-size: 10.5px;",
      "  background: #1a1a1a;",
      "  color: #a3e635;",
      "  padding: 4px 7px;",
      "  border-radius: 4px;",
      "  margin-top: 5px;",
      "  border: none;",
      "  display: block;",
      "}",
      ".pp-side-toggle {",
      "  position: fixed;",
      "  top: 42%;",
      "  right: 12px;",
      "  z-index: 9999999;",
      "  width: 28px;",
      "  height: 56px;",
      "  border-radius: 8px;",
      "  border: 1px solid #2a2a2a;",
      "  background: #0f0f0f;",
      "  color: #e5e5e5;",
      "  cursor: pointer;",
      "  transition: border-color 0.15s ease;",
      "}",
      ".pp-side-toggle:hover {",
      "  border-color: #4a4a4a;",
      "}",
      ".pp-results-drawer {",
      "  position: fixed;",
      "  right: 46px;",
      "  top: 10%;",
      "  width: min(380px, 34vw);",
      "  max-height: 76vh;",
      "  display: flex;",
      "  flex-direction: column;",
      "  gap: 10px;",
      "  background: #0f0f0f;",
      "  color: #e5e5e5;",
      "  border: 1px solid #1f1f1f;",
      "  border-radius: 8px;",
      "  padding: 12px;",
      "  z-index: 9999999;",
      "  transform: translateX(0);",
      "  transition: transform 0.2s ease;",
      "}",
      ".pp-results-drawer.pp-closed {",
      "  transform: translateX(calc(100% + 28px));",
      "}",
      ".pp-drawer-header {",
      "  display: grid;",
      "  gap: 6px;",
      "}",
      ".pp-title {",
      "  color: #ffffff;",
      "  font-family: 'Inter', -apple-system, sans-serif;",
      "}",
      ".pp-drawer-list {",
      "  overflow: auto;",
      "  display: grid;",
      "  gap: 8px;",
      "  flex: 1 1 auto;",
      "  min-height: 0;",
      "  padding-right: 4px;",
      "  scrollbar-width: thin;",
      "  scrollbar-color: #4a4a4a #1a1a1a;",
      "}",
      ".pp-drawer-list::-webkit-scrollbar {",
      "  width: 10px;",
      "}",
      ".pp-drawer-list::-webkit-scrollbar-track {",
      "  background: #1a1a1a;",
      "  border-radius: 999px;",
      "}",
      ".pp-drawer-list::-webkit-scrollbar-thumb {",
      "  background: #4a4a4a;",
      "  border-radius: 999px;",
      "  border: 2px solid #0f0f0f;",
      "}",
      ".pp-drawer-list::-webkit-scrollbar-thumb:hover {",
      "  background: #636363;",
      "}",
      ".pp-empty {",
      "  margin: 0;",
      "  color: #a3a3a3;",
      "}",
      ".pp-drawer-issue {",
      "  border: 1px solid #2a2a2a;",
      "  border-radius: 8px;",
      "  padding: 9px;",
      "  background: #151515;",
      "}",
      ".pp-drawer-issue.pp-critical {",
      "  border-color: #ef4444;",
      "}",
      ".pp-drawer-issue.pp-major {",
      "  border-color: #f97316;",
      "}",
      ".pp-drawer-issue.pp-minor {",
      "  border-color: #3b82f6;",
      "}",
      ".pp-property {",
      "  color: #ffffff;",
      "  font-family: 'Inter', -apple-system, sans-serif;",
      "}",
      ".pp-values {",
      "  margin: 6px 0 4px;",
      "  color: #a3a3a3;",
      "  font-size: 11px;",
      "}",
      ".pp-reason {",
      "  margin: 0;",
      "  color: #cfcfcf;",
      "  font-size: 11px;",
      "}",
      ".pp-fix {",
      "  display: block;",
      "  margin-top: 6px;",
      "  background: #1a1a1a;",
      "  color: #a3e635;",
      "  padding: 4px 7px;",
      "  border-radius: 4px;",
      "  border: none;",
      "  font-family: 'JetBrains Mono', 'Fira Code', monospace;",
      "  font-size: 10.5px;",
      "  word-break: break-word;",
      "}",
      ".pp-panel-actions {",
      "  display: flex;",
      "  gap: 8px;",
      "}",
      ".pp-issue-actions {",
      "  margin-top: 8px;",
      "  display: flex;",
      "  gap: 8px;",
      "}",
      ".pp-action-btn {",
      "  background: transparent;",
      "  border: 1px solid #2a2a2a;",
      "  color: #a3a3a3;",
      "  padding: 4px 10px;",
      "  border-radius: 4px;",
      "  font-size: 11px;",
      "  cursor: pointer;",
      "  transition: border-color 0.15s;",
      "}",
      ".pp-action-btn:hover:not(:disabled) {",
      "  border-color: #4a4a4a;",
      "  color: #e5e5e5;",
      "}",
      ".pp-action-btn:disabled {",
      "  opacity: 0.5;",
      "  cursor: not-allowed;",
      "}",
      ".pp-no-selector-hint {",
      "  margin-top: 5px;",
      "  color: #f97316;",
      "  font-size: 10.5px;",
      "}",
      "@media (max-width: 980px) {",
      "  .pp-results-drawer {",
      "    width: min(360px, 82vw);",
      "    max-height: 74vh;",
      "    right: 20px;",
      "  }",
      "}",
      ".pp-panel-count {",
      "  font-weight: 700;",
      "  font-size: 13px;",
      "  color: #ffffff;",
      "}",
      ".pp-panel-summary {",
      "  margin: 0;",
      "  color: #a3a3a3;",
      "}",
      "}"
    ].join("\n");
  }
})();
