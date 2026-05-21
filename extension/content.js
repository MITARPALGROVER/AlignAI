(function initAlignAIContentScript() {
  if (window.__alignAIContentLoaded) {
    return;
  }
  window.__alignAIContentLoaded = true;

  function logError(context, error, meta) {
    const normalizedError = error instanceof Error
      ? {
        name: error.name,
        message: error.message,
        stack: error.stack
      }
      : error;

    console.error("[AlignAI][content]", {
      context,
      error: normalizedError,
      meta: meta || null
    });
  }

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    try {
      if (!message || typeof message !== "object") {
        return false;
      }

      if (message.action === "extract-dom-spec") {
        const result = extractDomSpec(message.selector);
        sendResponse(result);
        return true;
      }

      if (message.action === "extract-page-spec") {
        const result = extractPageSpec();
        sendResponse(result);
        return true;
      }

      if (message.action === "highlight") {
        const result = highlightSelector(message.selector);
        sendResponse(result);
        return true;
      }

      if (message.action === "clear-overlays") {
        clearInjectedArtifacts();
        return false;
      }

      return false;
    } catch (error) {
      logError("onMessage handler failed", error, {
        action: message && message.action ? message.action : "unknown"
      });
      sendResponse({
        ok: false,
        error: "Unexpected content script error. Check console for details."
      });
      return true;
    }
  });

  function extractDomSpec(selector) {
    if (!selector || typeof selector !== "string") {
      logError("extractDomSpec invalid selector", new Error("Selector missing or invalid type"), { selector });
      return {
        ok: false,
        error: "Element not found on this page. Check your CSS selector."
      };
    }

    const element = document.querySelector(selector);
    if (!element) {
      logError("extractDomSpec element not found", new Error("Selector did not match an element"), { selector });
      return {
        ok: false,
        error: "Element not found on this page. Check your CSS selector."
      };
    }

    const computed = window.getComputedStyle(element);
    const rect = element.getBoundingClientRect();

    return {
      ok: true,
      domSpec: {
        backgroundColor: cssColorToHex(computed.backgroundColor),
        color: cssColorToHex(computed.color),
        fontSize: computed.fontSize,
        fontFamily: normalizeFontFamily(computed.fontFamily),
        fontWeight: computed.fontWeight,
        letterSpacing: computed.letterSpacing,
        lineHeight: computed.lineHeight,
        paddingTop: computed.paddingTop,
        paddingBottom: computed.paddingBottom,
        paddingLeft: computed.paddingLeft,
        paddingRight: computed.paddingRight,
        gap: computed.gap,
        borderRadius: computed.borderRadius,
        borderWidth: computed.borderWidth,
        borderColor: cssColorToHex(computed.borderColor),
        width: `${Math.round(rect.width * 100) / 100}px`,
        height: `${Math.round(rect.height * 100) / 100}px`
      }
    };
  }

  function extractPageSpec() {
    const restoreSnapshotContext = beginStableSnapshotCapture();

    try {
      const candidateSet = new Set();
      const selectors = [
        "header, nav, main, section, article, footer, aside",
        "h1, h2, h3, p, a, button, input, textarea, select, label, img",
        "[id], [class], [role], [data-testid], [aria-label]"
      ];

      for (const query of selectors) {
        document.querySelectorAll(query).forEach((node) => {
          if (node instanceof HTMLElement) {
            candidateSet.add(node);
          }
        });
      }

      const candidates = Array.from(candidateSet);

      const elements = [];
      const landmarks = [];
      for (const element of candidates) {
        if (!(element instanceof HTMLElement)) {
          continue;
        }

        const rect = element.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) {
          continue;
        }

        const computed = window.getComputedStyle(element);
        if (computed.visibility === "hidden" || computed.display === "none") {
          continue;
        }

        const selector = getElementSelector(element);
        const text = (element.innerText || "").replace(/\s+/g, " ").trim();
        const priority = getElementPriority(element, rect, computed, text);

        const normalized = {
          selector,
          tag: element.tagName.toLowerCase(),
          role: element.getAttribute("role") || null,
          ariaLabel: element.getAttribute("aria-label") || null,
          id: element.id || null,
          classes: Array.from(element.classList || []).slice(0, 8),
          text: text ? text.slice(0, 180) : null,
          width: `${Math.round(rect.width * 100) / 100}px`,
          height: `${Math.round(rect.height * 100) / 100}px`,
          x: `${Math.round(rect.x * 100) / 100}px`,
          y: `${Math.round(rect.y * 100) / 100}px`,
          priority,
          styles: {
            display: computed.display,
            position: computed.position,
            color: cssColorToHex(computed.color),
            backgroundColor: cssColorToHex(computed.backgroundColor),
            fontSize: computed.fontSize,
            fontFamily: normalizeFontFamily(computed.fontFamily),
            fontWeight: computed.fontWeight,
            lineHeight: computed.lineHeight,
            letterSpacing: computed.letterSpacing,
            textAlign: computed.textAlign,
            textTransform: computed.textTransform,
            marginTop: computed.marginTop,
            marginRight: computed.marginRight,
            marginBottom: computed.marginBottom,
            marginLeft: computed.marginLeft,
            paddingTop: computed.paddingTop,
            paddingRight: computed.paddingRight,
            paddingBottom: computed.paddingBottom,
            paddingLeft: computed.paddingLeft,
            gap: computed.gap,
            justifyContent: computed.justifyContent,
            alignItems: computed.alignItems,
            borderRadius: computed.borderRadius,
            borderWidth: computed.borderWidth,
            borderColor: cssColorToHex(computed.borderColor),
            boxShadow: normalizeShadow(computed.boxShadow)
          }
        };

        elements.push(normalized);

        if (isLandmarkElement(normalized)) {
          landmarks.push(normalized);
        }

        if (elements.length >= 760) {
          break;
        }
      }

      elements.sort((a, b) => b.priority - a.priority);
      landmarks.sort((a, b) => b.priority - a.priority);

      const prioritizedElements = elements.slice(0, 360);
      const prioritizedLandmarks = landmarks.slice(0, 120);

      return {
        ok: true,
        pageUrl: window.location.href,
        pageSpec: {
          title: document.title || "",
          viewport: {
            width: `${window.innerWidth}px`,
            height: `${window.innerHeight}px`
          },
          elementCount: prioritizedElements.length,
          landmarks: prioritizedLandmarks,
          elements: prioritizedElements
        }
      };
    } catch (error) {
      logError("extractPageSpec failed", error);
      return {
        ok: false,
        error: "Failed to inspect current page. Check console for details."
      };
    } finally {
      restoreSnapshotContext();
    }
  }

  function beginStableSnapshotCapture() {
    const scrollX = window.scrollX || window.pageXOffset || 0;
    const scrollY = window.scrollY || window.pageYOffset || 0;
    let styleNode = null;

    try {
      window.scrollTo(0, 0);
    } catch {
      // Ignore cross-origin frame/scroll restrictions.
    }

    try {
      styleNode = document.createElement("style");
      styleNode.id = "__alignai_snapshot_stabilizer";
      styleNode.textContent = [
        "*, *::before, *::after {",
        "  animation: none !important;",
        "  transition-property: none !important;",
        "  transition-duration: 0s !important;",
        "}",
        "html {",
        "  scroll-behavior: auto !important;",
        "}"
      ].join("\n");
      (document.head || document.documentElement).appendChild(styleNode);
    } catch {
      // Ignore style injection failures; extraction still continues.
    }

    return () => {
      if (styleNode && styleNode.parentNode) {
        styleNode.parentNode.removeChild(styleNode);
      }
      try {
        window.scrollTo(scrollX, scrollY);
      } catch {
        // Ignore restore scroll failures.
      }
    };
  }

  function highlightSelector(selector) {
    if (!selector || typeof selector !== "string") {
      logError("highlight invalid selector", new Error("Selector missing or invalid type"), { selector });
      return {
        ok: false,
        error: "Element not found on this page. Check your CSS selector."
      };
    }

    const match = resolveBestElementBySelector(selector);
    const element = match && match.element ? match.element : null;
    if (!element) {
      logError("highlight element not found", new Error("Selector did not match an element"), { selector });
      return {
        ok: false,
        error: "Element not found on this page. Try rerunning review to refresh selectors."
      };
    }

    try {
      element.scrollIntoView({
        behavior: "smooth",
        block: "center",
        inline: "nearest"
      });
    } catch {
      // Ignore scroll failures and continue highlighting.
    }

    const originalOutline = element.style.outline;
    const originalOutlineOffset = element.style.outlineOffset;
    const originalTransition = element.style.transition;
    const originalBoxShadow = element.style.boxShadow;

    element.style.transition = "outline 120ms ease-in-out, box-shadow 120ms ease-in-out";
    element.style.outline = "3px solid #ef4444";
    element.style.outlineOffset = "2px";
    element.style.boxShadow = "0 0 0 5px rgba(239, 68, 68, 0.25)";

    window.setTimeout(() => {
      element.style.outline = originalOutline;
      element.style.outlineOffset = originalOutlineOffset;
      element.style.transition = originalTransition;
      element.style.boxShadow = originalBoxShadow;
    }, 1600);

    return {
      ok: true,
      selector: match && match.matchedSelector ? match.matchedSelector : selector
    };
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
      return {
        element: visible[0] || null,
        matchedSelector: variant
      };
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

  function clearInjectedArtifacts() {
    const injectedSelectors = [
      "#pp-styles",
      "#pp-root-layer",
      "#pp-floating-panel",
      ".pp-annotation-badge",
      ".pp-tooltip"
    ];

    for (const selector of injectedSelectors) {
      document.querySelectorAll(selector).forEach((node) => node.remove());
    }
  }

  function normalizeFontFamily(fontFamily) {
    if (!fontFamily) {
      return "";
    }

    const firstFamily = fontFamily.split(",")[0] || "";
    return firstFamily.replace(/['"]/g, "").trim();
  }

  function getElementSelector(element) {
    if (element.id) {
      return `#${cssEscape(element.id)}`;
    }

    const quick = buildCompactSelector(element);
    if (quick && document.querySelectorAll(quick).length === 1) {
      return quick;
    }

    return buildUniqueSelector(element);
  }

  function buildCompactSelector(element) {
    const tag = element.tagName.toLowerCase();
    const classList = Array.from(element.classList || []).filter(Boolean).slice(0, 2);
    if (!classList.length) {
      return tag;
    }
    return `${tag}.${classList.map(cssEscape).join(".")}`;
  }

  function buildUniqueSelector(element) {
    const parts = [];
    let current = element;
    let depth = 0;

    while (current && current.nodeType === 1 && depth < 6) {
      const tag = current.tagName.toLowerCase();
      const classList = Array.from(current.classList || []).filter(Boolean).slice(0, 2);

      let segment = tag;
      if (classList.length) {
        segment += `.${classList.map(cssEscape).join(".")}`;
      }

      if (current.parentElement) {
        const siblings = Array.from(current.parentElement.children).filter((child) => child.tagName === current.tagName);
        if (siblings.length > 1) {
          segment += `:nth-of-type(${siblings.indexOf(current) + 1})`;
        }
      }

      parts.unshift(segment);
      const candidate = parts.join(" > ");
      if (document.querySelectorAll(candidate).length === 1) {
        return candidate;
      }

      current = current.parentElement;
      if (current && current.id) {
        parts.unshift(`#${cssEscape(current.id)}`);
        return parts.join(" > ");
      }
      depth += 1;
    }

    return parts.join(" > ") || element.tagName.toLowerCase();
  }

  function isLandmarkElement(elementSpec) {
    const tag = elementSpec.tag;
    if (["header", "nav", "main", "section", "article", "footer", "aside", "h1", "h2", "button"].includes(tag)) {
      return true;
    }
    return Boolean(elementSpec.role);
  }

  function getElementPriority(element, rect, computed, text) {
    const tag = element.tagName.toLowerCase();
    let score = 0;

    if (["header", "nav", "main", "section", "article", "footer", "aside"].includes(tag)) {
      score += 70;
    }

    if (["h1", "h2", "h3", "button", "a", "input", "textarea", "select"].includes(tag)) {
      score += 55;
    }

    if (element.id) {
      score += 20;
    }

    if (element.classList.length) {
      score += 10;
    }

    if (text && text.length >= 3) {
      score += Math.min(18, Math.floor(text.length / 14));
    }

    const area = rect.width * rect.height;
    if (area >= 180000) {
      score += 26;
    } else if (area >= 30000) {
      score += 18;
    } else if (area >= 8000) {
      score += 10;
    }

    if (computed.display === "flex" || computed.display === "grid") {
      score += 12;
    }

    if (element.childElementCount >= 2) {
      score += 8;
    }

    return score;
  }

  function normalizeShadow(shadowValue) {
    if (!shadowValue || shadowValue === "none") {
      return null;
    }
    return String(shadowValue).slice(0, 120);
  }

  function cssEscape(value) {
    if (window.CSS && typeof window.CSS.escape === "function") {
      return window.CSS.escape(value);
    }
    return String(value).replace(/[^a-zA-Z0-9_-]/g, "\\$&");
  }

  function cssColorToHex(input) {
    if (!input || typeof input !== "string") {
      return input;
    }

    const value = input.trim().toLowerCase();

    if (value === "transparent") {
      return "#00000000";
    }

    if (value.startsWith("#")) {
      return normalizeHex(value);
    }

    const rgbMatch = value.match(/^rgba?\(([^)]+)\)$/);
    if (!rgbMatch) {
      return input;
    }

    const channels = rgbMatch[1].split(",").map((part) => part.trim());
    if (channels.length < 3) {
      return input;
    }

    const r = clamp255(Number(channels[0]));
    const g = clamp255(Number(channels[1]));
    const b = clamp255(Number(channels[2]));
    const alpha = channels.length >= 4 ? clamp01(Number(channels[3])) : 1;

    const rgbHex = `#${toHex(r)}${toHex(g)}${toHex(b)}`;
    if (alpha < 1) {
      return `${rgbHex}${toHex(Math.round(alpha * 255))}`;
    }

    return rgbHex;
  }

  function normalizeHex(hexValue) {
    const clean = hexValue.replace("#", "");
    if (clean.length === 3) {
      return `#${clean[0]}${clean[0]}${clean[1]}${clean[1]}${clean[2]}${clean[2]}`.toLowerCase();
    }
    if (clean.length === 4) {
      return `#${clean[0]}${clean[0]}${clean[1]}${clean[1]}${clean[2]}${clean[2]}${clean[3]}${clean[3]}`.toLowerCase();
    }
    return `#${clean}`.toLowerCase();
  }

  function clamp255(value) {
    if (!Number.isFinite(value)) {
      return 0;
    }
    return Math.max(0, Math.min(255, Math.round(value)));
  }

  function clamp01(value) {
    if (!Number.isFinite(value)) {
      return 1;
    }
    return Math.max(0, Math.min(1, value));
  }

  function toHex(value) {
    return value.toString(16).padStart(2, "0");
  }
})();
