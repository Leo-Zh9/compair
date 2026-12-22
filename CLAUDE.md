# Datum

Reviews CAD, mesh, robot and drawing changes on GitHub pull requests.

## Where things are

- `site/`: public browser reviewer and the comparison engine for non-STEP files
- `action.yml`, `.github/actions/revision-report/`: the GitHub Action and its comment
- `services/api/`: Go matcher and CLI. `workers/geometry/`: Python geometry worker (exact STEP path)
- `fixtures/controlled/`: revision pairs with known answers in `truth.json`
- `apps/web/`, `db/`, `deploy/`: self-hosted workbench. Not a current priority

## Checks

- Site: `cd site && npm ci && npm run typecheck && npm test && npm run build`
- Quality score: `cd site && node scripts/quality.mjs` for the browser engine; add `--comment` for the exact engine and comment once `make setup` has run. `todo` lines are known wrong or missing answers
- Comment: `cd .github/actions/revision-report && python3 -m unittest test_comment test_plan`
- STEP engine: `make setup`, then `make test` and `./scripts/ci-checks.sh`

## Rules

- A wrong answer is worse than "inconclusive". Never hide uncertainty to make a report cleaner.
- Fix causes. If only a workaround is possible, call it one.
- Never special-case a test input. Never edit fixtures, `truth.json` or benchmark definitions to make a check pass.
- Do not claim speed, accuracy or adoption that a file in `results/` does not support.
- CAD files are never uploaded to a Datum server.
- This repository is public. Keep rival analysis, plans about customers and secrets out of it.

Agents working on a schedule also follow `docs/agents.md`.
