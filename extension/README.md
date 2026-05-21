# AlignAI UI Review Assistant Extension

AlignAI is a Manifest V3 Chrome extension that helps engineers compare an implemented UI against a Figma reference image and quickly spot visual regressions. It captures the active tab, analyzes pixel-level mismatches, annotates issues, and produces a prioritized fix plan.

## What it does

- Compares a Figma reference image to a live screenshot of the current tab
- Detects mismatches (layout, spacing, typography, color, and component state)
- Scores and prioritizes issues by severity
- Renders annotation overlays directly on the screenshot
- Generates a practical, ordered fix plan

## Quick start

1. Install dependencies: `npm install`
2. Build the extension: `npm run build`
3. Load the unpacked extension:
   - Open `chrome://extensions`
   - Enable Developer mode
   - Click Load unpacked
   - Select the `extension/dist` folder
4. Run tests (optional): `npm run test`

## Usage flow

1. Upload the Figma reference image.
2. Capture the implemented screen from the active tab.
3. Run the review to see a score, annotations, and a fix plan.
4. Optionally reload the last review from extension storage.

## Scripts

- `npm run build` - Compile TypeScript and copy manifest assets into `dist/`.
- `npm run dev` - Watch mode for TypeScript compilation.
- `npm run typecheck` - Type-check without emitting output.
- `npm run test` - Run unit tests once.
- `npm run test:watch` - Run tests in watch mode.

## Runtime messaging API

The popup communicates with the background service worker using these message types:

- `capture-visible-tab`
- `save-last-review`
- `get-last-review`

## Permissions

The extension currently requires:

- `activeTab`, `scripting`, `storage`, `tabs`
- Host permissions for `https://api.figma.com/*` and `https://openrouter.ai/*`

## Project structure

- `src/popup/index.ts` - Popup UI logic, review flow, and annotation rendering.
- `src/background/index.ts` - Tab capture and review persistence.
- `src/domain/review/uiDiffEngine.ts` - Block-based visual comparison and mismatch classification.
- `src/domain/review/aiSuggestionEngine.ts` - Issue prioritization and fix-plan generation.

## Build output

The compiled extension is emitted to `dist/` and should be loaded into Chrome as an unpacked extension.

## Notes

- The current review flow is image-based; it does not require DOM inspection.
- Reference images should be exported from Figma at the same scale as the implementation for best results.
