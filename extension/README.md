# AlignAI

AlignAI is a Manifest V3 Chrome extension for comparing a selected Figma node against the live DOM of the current website. It extracts page styles and structure, compares them with Figma data, and highlights actionable UI mismatches directly on the page.

## What It Does

- Reads a Figma frame or node URL using a Figma API token.
- Inspects the active tab's DOM, computed styles, layout, text, and selectors.
- Uses OpenRouter plus deterministic checks to find visual mismatches.
- Shows a match score, prioritized issue list, selector hints, and suggested fixes.
- Renders in-page overlays so issues can be reviewed in context.

## Quick Start

1. Open `chrome://extensions`.
2. Enable Developer mode.
3. Click Load unpacked.
4. Select this `extension` folder.
5. Open a target website, launch AlignAI, add your Figma URL and API keys, then run a review.

## Main Files

- `manifest.json` - Chrome extension manifest.
- `popup.html` / `popup.js` - Extension popup, settings, review flow, and results panel.
- `content.js` - DOM/style extraction and element highlighting on the active page.
- `overlay.js` - On-page annotations and review drawer.
- `background.js` - Extension UI opening fallback.
- `styles/` - Styling for the popup, landing page, overlay, and presentation page.
- `icons/` - Extension icon assets.

## Web Pages

- `index.html` - Public/dashboard-style project page.
- `testing-figma.html` - Test webpage for running review comparisons.
- `presentation.html` - Presentation/demo page.
- `ppt-img/` - Presentation image assets.

## Permissions

The extension uses:

- `activeTab`, `scripting`, `storage`, `tabs`
- Host permissions for `https://api.figma.com/*` and `https://openrouter.ai/*`
