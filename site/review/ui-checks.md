# UI regression review

December 17, 2026

- Production build and TypeScript compilation passed.
- Seven visibility tests passed, including public sample placement pairing and reversible bulk hiding.
- Playwright passed at 1920×1080, 1440×900, 1024×768, 768×1024, 390×844, 320×568 and 844×390. Checked landing tabs, workflow copying, category selection, overlay/split view, revision-label separation and horizontal overflow. Desktop stays within the viewport; short phone layouts scroll inside the content area.
- Rendered canvas checks found green additions, red removals, blue moves and purple inconclusive geometry after selection. No yellow highlight pixels appeared in the three DoomCube checks.
- A pointer test clicked blue geometry through the translucent assembly context and confirmed the Moved category and selected row. The full reviewer also passed overlay/split switching.
- Desktop and phone screenshots were reviewed. WebGL checks used Chromium with software rendering and reduced motion. They do not replace checks on every browser or physical GPU.

The repeatable layout check is `site/scripts/demo/check-ui.cjs`. It saves screenshots and a JSON result file; setup is in the adjacent README.
