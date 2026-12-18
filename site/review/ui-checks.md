# Reviewer checks

The current audit is in [docs/ui-audit.md](../../docs/ui-audit.md).

From `site/`, run `npm run typecheck`, `npm test` and `npm run build`. With the reviewer running, `npm run test:browser` checks file validation, swapping, failed-import recovery, cancellation, report exports, comparison modes and responsive layouts.

The earlier DoomCube landing page used category tabs and a separate setup view. Its screenshots document that interface. The compatibility command `npm run test:ui` in `site/scripts/demo/` now calls the current reviewer check.

Browser checks use Chromium and respect reduced motion. Other browsers, physical devices and GPU drivers can render differently.
