# AlignAI UI Review Assistant Extension

AI-assisted Chrome Extension (Manifest V3) for design-to-development review accuracy.

It compares:

- Reference screen exported from Figma
- Implemented screen captured from the live browser tab

Then it automatically:

- Detects visual mismatches (spacing, alignment, sizing, typography, color, component state)
- Prioritizes issues by severity and score
- Draws visual annotations directly on the implemented screenshot
- Generates a practical fix plan for engineers

## Quick Start

1. Install dependencies:
   - `npm install`
2. Build extension:
   - `npm run build`
3. Run tests:
   - `npm run test`
4. Load unpacked extension in Chrome:
   - Open `chrome://extensions`
   - Enable Developer mode
   - Click Load unpacked
   - Select the `extension/dist` folder

## Runtime Messaging API

- `capture-visible-tab`
- `save-last-review`
- `get-last-review`

## Workflow

1. Upload reference image from Figma.
2. Capture the implemented screen from the active tab.
3. Run AI review.
4. Inspect issue list and annotation overlay.
5. Save and reload last review from extension storage.

## Core Modules

- `src/domain/review/uiDiffEngine.ts`:
   Block-based visual comparison and mismatch classification.
- `src/domain/review/aiSuggestionEngine.ts`:
   Prioritized fix-plan generation.
- `src/popup/index.ts`:
   End-user workflow and annotation rendering.
- `src/background/index.ts`:
   Tab capture and review persistence.
