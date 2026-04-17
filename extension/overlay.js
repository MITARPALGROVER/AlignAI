(function initAlignAIOverlayScript() {
  if (window.__alignAIOverlayLoaded) {
    return;
  }
  window.__alignAIOverlayLoaded = true;

  let activeTooltip = null;
  let overlayHost = null;
  let overlayRoot = null;
  const BADGE_SIZE = 32;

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
      marker.className = `pp-annotation pp-annotation-box pp-${normalizeSeverity(group.severity)}`;
      marker.style.top = `${Math.max(0, docTop)}px`;
      marker.style.left = `${Math.max(0, docLeft)}px`;
      marker.style.width = `${Math.max(1, rect.width)}px`;
      marker.style.height = `${Math.max(1, rect.height)}px`;
      root.appendChild(marker);

      const badge = document.createElement("button");
      badge.type = "button";
      badge.className = `pp-annotation pp-annotation-badge pp-${normalizeSeverity(group.severity)}`;
      const viewportRight = window.scrollX + window.innerWidth;
      const preferredLeft = docLeft + rect.width - Math.round(BADGE_SIZE * 0.35);
      const clampedLeft = Math.min(
        viewportRight - BADGE_SIZE - 8,
        Math.max(8, preferredLeft)
      );

      badge.style.top = `${Math.max(8, docTop - Math.round(BADGE_SIZE * 0.45))}px`;
      badge.style.left = `${Math.max(8, clampedLeft)}px`;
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

    let cssText = "";
    try {
      const response = await fetch(chrome.runtime.getURL("styles/overlay.css"));
      if (response.ok) {
        cssText = await response.text();
      }
    } catch (error) {
      logError("ensureStyles fetch failed", error);
      cssText = "";
    }

    styleTag.textContent = cssText || defaultOverlayCss();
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

    const meta = document.createElement("p");
    meta.className = "pp-count";
    const matchText = Number.isFinite(result.matchScore)
      ? `${Math.max(0, Math.min(100, Math.round(result.matchScore)))}% match`
      : "Match unavailable";
    meta.textContent = `${matchText} | Issues: ${result.issues.length} | Highlighted: ${matchedIssueCount}`;

    const summary = document.createElement("p");
    summary.className = "pp-summary";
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
    header.appendChild(meta);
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

    const highlightBtn = document.createElement("button");
    highlightBtn.type = "button";
    highlightBtn.className = "pp-annotation pp-action-btn pp-action-highlight";
    highlightBtn.textContent = "Highlight";
    highlightBtn.disabled = !resolveBestElementBySelector(issue.selector);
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
      return;
    }

    const previousOutline = element.style.outline;
    const previousOffset = element.style.outlineOffset;
    const previousTransition = element.style.transition;

    element.style.transition = "outline 120ms ease-in-out";
    element.style.outline = "3px solid #ef4444";
    element.style.outlineOffset = "2px";

    window.setTimeout(() => {
      element.style.outline = previousOutline;
      element.style.outlineOffset = previousOffset;
      element.style.transition = previousTransition;
    }, 700);
  }

  function resolveBestElementBySelector(selector) {
    if (!selector || typeof selector !== "string") {
      return null;
    }

    let candidates = [];
    try {
      candidates = Array.from(document.querySelectorAll(selector));
    } catch {
      return null;
    }

    const visible = candidates.filter((element) => isVisibleElement(element));
    if (!visible.length) {
      return null;
    }

    visible.sort((a, b) => scoreElementForHighlight(b) - scoreElementForHighlight(a));
    return visible[0] || null;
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
    let score = rect.width * rect.height;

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

    return score;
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
    property.className = "pp-property";
    property.textContent = issues.length > 1
      ? `${issues.length} issues on ${truncateSelector(group && group.selector ? group.selector : "element")}`
      : String(primary && primary.property ? primary.property : "issue");
    tooltip.appendChild(property);

    if (!issues.length) {
      const empty = document.createElement("p");
      empty.className = "pp-values";
      empty.textContent = "No issue details available.";
      tooltip.appendChild(empty);
    } else if (issues.length === 1) {
      const values = document.createElement("p");
      values.className = "pp-values";
      values.textContent = `Figma: ${primary.figmaValue || "n/a"} | Implemented: ${primary.implementedValue || "n/a"}`;

      const fix = document.createElement("code");
      fix.className = "pp-fix";
      fix.textContent = String(primary.fix || "No suggested fix.");

      tooltip.appendChild(values);
      tooltip.appendChild(fix);
    } else {
      issues.slice(0, 4).forEach((issue, index) => {
        const item = document.createElement("p");
        item.className = "pp-values";
        item.textContent = `${index + 1}. ${String(issue.property || "issue")}: ${issue.figmaValue || "n/a"} vs ${issue.implementedValue || "n/a"}`;
        tooltip.appendChild(item);
      });

      if (issues.length > 4) {
        const more = document.createElement("p");
        more.className = "pp-values";
        more.textContent = `+${issues.length - 4} more issues in side panel`;
        tooltip.appendChild(more);
      }

      const selectorText = document.createElement("code");
      selectorText.className = "pp-fix";
      selectorText.textContent = `Selector: ${group.selector}`;
      tooltip.appendChild(selectorText);
    }

    const rect = badge.getBoundingClientRect();
    const width = 260;
    const docLeft = window.scrollX + rect.left;
    const docTop = window.scrollY + rect.top;
    const minLeft = window.scrollX + 8;
    const maxLeft = window.scrollX + window.innerWidth - width - 12;
    const left = Math.min(maxLeft, Math.max(minLeft, docLeft - 110));
    const top = Math.min(window.scrollY + window.innerHeight - 120, docTop + rect.height + 8);
    tooltip.style.left = `${left}px`;
    tooltip.style.top = `${top}px`;

    overlayRoot.appendChild(tooltip);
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

  function normalizeSeverity(input) {
    const value = String(input || "").toLowerCase();
    if (value === "critical" || value === "major" || value === "minor") {
      return value;
    }
    return "minor";
  }

  function badgeLabel(index) {
    const labels = [
      "\u2460", "\u2461", "\u2462", "\u2463", "\u2464",
      "\u2465", "\u2466", "\u2467", "\u2468", "\u2469",
      "\u246A", "\u246B", "\u246C", "\u246D", "\u246E",
      "\u246F", "\u2470", "\u2471", "\u2472", "\u2473"
    ];

    if (index >= 1 && index <= labels.length) {
      return labels[index - 1];
    }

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
      ".pp-annotation-box {",
      "  position: absolute;",
      "  pointer-events: none;",
      "  z-index: 999998;",
      "  border: 2px dashed;",
      "  border-radius: 6px;",
      "  background: rgba(255,255,255,0.02);",
      "}",
      "#pp-results-drawer, #pp-results-drawer *, #pp-side-toggle, .pp-tooltip, .pp-tooltip * {",
      "  font-family: 'Segoe UI', 'Inter', 'Helvetica Neue', Arial, sans-serif !important;",
      "  font-style: normal !important;",
      "  letter-spacing: normal !important;",
      "}",
      "#pp-results-drawer code, #pp-results-drawer .pp-fix, .pp-tooltip code, .pp-tooltip .pp-fix {",
      "  font-family: Consolas, 'Courier New', monospace !important;",
      "}",
      ".pp-annotation-box.pp-critical { background: rgba(239,68,68,0.08); border-color: #ef4444; }",
      ".pp-annotation-box.pp-major { background: rgba(249,115,22,0.08); border-color: #f97316; }",
      ".pp-annotation-box.pp-minor { background: rgba(234,179,8,0.08); border-color: #eab308; }",
      ".pp-annotation-badge {",
      "  position: absolute;",
      "  width: 32px; height: 32px;",
      "  border-radius: 50%;",
      "  font-size: 16px; font-weight: 800; line-height: 1;",
      "  display: flex; align-items: center; justify-content: center;",
      "  cursor: pointer;",
      "  z-index: 999999;",
      "  border: 3px solid;",
      "  color: white;",
      "  box-shadow: 0 2px 10px rgba(0,0,0,0.45);",
      "  text-shadow: 0 1px 2px rgba(0,0,0,0.85);",
      "}",
      ".pp-critical { background: #ef4444; border-color: #b91c1c; }",
      ".pp-major { background: #f97316; border-color: #c2410c; }",
      ".pp-minor { background: #eab308; border-color: #a16207; }",
      ".pp-tooltip {",
      "  position: absolute;",
      "  background: #1e1e2e;",
      "  color: #cdd6f4;",
      "  padding: 10px 14px;",
      "  border-radius: 8px;",
      "  font-size: 12px;",
      "  max-width: 240px;",
      "  z-index: 9999999;",
      "  box-shadow: 0 4px 20px rgba(0,0,0,0.4);",
      "}",
      ".pp-floating-panel {",
      "  position: fixed;",
      "  right: 14px;",
      "  bottom: 14px;",
      "  background: #1f2937;",
      "  color: #f8fafc;",
      "  border: 1px solid #334155;",
      "  padding: 10px 12px;",
      "  border-radius: 10px;",
      "  box-shadow: 0 8px 24px rgba(0,0,0,0.35);",
      "  z-index: 9999999;",
      "  width: 230px;",
      "}",
      ".pp-floating-panel p { margin: 4px 0 8px; font-size: 12px; }",
      ".pp-panel-actions { display: flex; gap: 8px; }",
      ".pp-action-btn {",
      "  appearance: none;",
      "  cursor: pointer;",
      "  border: 1px solid #4b607d;",
      "  background: linear-gradient(180deg, #334155 0%, #263448 100%);",
      "  color: #f8fafc;",
      "  border-radius: 8px;",
      "  padding: 6px 10px;",
      "  font-size: 12px;",
      "  font-weight: 600;",
      "  line-height: 1.2;",
      "  letter-spacing: 0.15px;",
      "  transition: transform 140ms ease, background-color 140ms ease, border-color 140ms ease, box-shadow 140ms ease;",
      "}",
      ".pp-action-btn:hover:not(:disabled) {",
      "  transform: translateY(-1px);",
      "  background: linear-gradient(180deg, #3f526d 0%, #304258 100%);",
      "  border-color: #7388a6;",
      "  box-shadow: 0 6px 16px rgba(15,23,42,0.35);",
      "}",
      ".pp-action-btn:disabled {",
      "  cursor: not-allowed;",
      "  opacity: 0.48;",
      "  filter: saturate(0.65);",
      "  transform: none;",
      "  box-shadow: none;",
      "}",
      ".pp-action-highlight {",
      "  border-color: #4f7fff;",
      "  background: linear-gradient(180deg, #335dcc 0%, #2a4ca8 100%);",
      "  color: #f8fbff;",
      "}",
      ".pp-action-highlight:hover:not(:disabled) {",
      "  border-color: #7ca4ff;",
      "  background: linear-gradient(180deg, #3c69df 0%, #3157be 100%);",
      "}",
      ".pp-action-copy {",
      "  border-color: #5f728f;",
      "  background: linear-gradient(180deg, #334155 0%, #2a3649 100%);",
      "}",
      ".pp-action-copy:hover:not(:disabled) {",
      "  border-color: #8aa0bf;",
      "  background: linear-gradient(180deg, #3b4d66 0%, #314157 100%);",
      "}",
      ".pp-side-toggle {",
      "  position: fixed;",
      "  top: 42%;",
      "  right: 12px;",
      "  z-index: 9999999;",
      "  width: 28px;",
      "  height: 56px;",
      "  border-radius: 8px;",
      "  border: 1px solid #475569;",
      "  background: linear-gradient(180deg, #1f2937 0%, #172131 100%);",
      "  color: #f8fafc;",
      "  cursor: pointer;",
      "  box-shadow: 0 8px 18px rgba(2,6,23,0.38);",
      "  transition: transform 180ms ease, background-color 180ms ease, border-color 180ms ease;",
      "}",
      ".pp-side-toggle:hover {",
      "  transform: translateX(-2px);",
      "  border-color: #64748b;",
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
      "  background: linear-gradient(180deg, #0f172a 0%, #0b1323 100%);",
      "  color: #e2e8f0;",
      "  border: 1px solid #334155;",
      "  border-radius: 12px;",
      "  padding: 12px;",
      "  box-shadow: 0 14px 34px rgba(0,0,0,0.42);",
      "  z-index: 9999999;",
      "  transform: translateX(0);",
      "  opacity: 1;",
      "  visibility: visible;",
      "  pointer-events: auto;",
      "  transition: transform 240ms cubic-bezier(0.2,0.9,0.2,1), opacity 200ms ease, visibility 200ms ease;",
      "  backdrop-filter: blur(6px);",
      "}",
      ".pp-results-drawer.pp-closed { transform: translateX(calc(100% + 28px)); opacity: 0; visibility: hidden; pointer-events: none; }",
      ".pp-drawer-list { overflow: auto; display: grid; gap: 8px; padding-right: 6px; scrollbar-width: thin; scrollbar-color: rgba(148,163,184,0.65) rgba(30,41,59,0.35); scroll-behavior: smooth; }",
      ".pp-drawer-list::-webkit-scrollbar { width: 10px; }",
      ".pp-drawer-list::-webkit-scrollbar-track { background: rgba(30,41,59,0.35); border-radius: 999px; }",
      ".pp-drawer-list::-webkit-scrollbar-thumb { background: linear-gradient(180deg, rgba(148,163,184,0.85), rgba(100,116,139,0.85)); border-radius: 999px; border: 2px solid rgba(15,23,42,0.9); }",
      ".pp-drawer-list::-webkit-scrollbar-thumb:hover { background: linear-gradient(180deg, rgba(186,197,212,0.95), rgba(120,138,164,0.95)); }",
      ".pp-drawer-issue { border: 1px solid #334155; border-radius: 10px; padding: 9px; background: rgba(148,163,184,0.08); transition: border-color 140ms ease, background-color 140ms ease, transform 140ms ease; }",
      ".pp-drawer-issue:hover { transform: translateY(-1px); background: rgba(148,163,184,0.13); }",
      ".pp-drawer-issue.pp-critical { border-color: #ef4444; }",
      ".pp-drawer-issue.pp-major { border-color: #f97316; }",
      ".pp-drawer-issue.pp-minor { border-color: #eab308; }",
      ".pp-issue-actions { margin-top: 8px; display: flex; gap: 6px; }",
      ".pp-issue-actions .pp-action-btn { min-width: 84px; }",
      ".pp-summary { margin: 4px 0 6px; font-size: 12px; line-height: 1.4; color: #cbd5e1; }",
      "@media (max-width: 980px) { .pp-results-drawer { width: min(340px, 78vw); max-height: 72vh; right: 42px; } .pp-side-toggle { right: 8px; } }",
      ".pp-tooltip p { margin: 6px 0; }",
      ".pp-tooltip code { display: block; color: #89b4fa; word-break: break-word; }"
    ].join("\n");
  }
})();
