# Self-hosted workbench

This Next.js workbench imports STEP revisions, shows assembly structure and stores team review decisions. It runs with the Go API, geometry workers, PostgreSQL and artifact storage.\n\nThe [public reviewer](../../site/README.md) supports additional file formats and keeps files and decisions on the device. Direct multi-format uploads and GitHub bot commands are outside this workbench.

## Run

- Needs Node 24 and pnpm 10.20. From the repository root: `pnpm install`.
- Needs the Postgres database with the Compair migrations applied, the Go service (`COMPAIR_API_URL`)
  for live status and report export, and the geometry worker for imports.
- Start the dev server on port 3000:

  ```
  DATABASE_URL=postgres://compair@localhost:55432/compair_dev \
  COMPAIR_STORAGE=file:///abs/path/to/blobs \
  COMPAIR_API_URL=http://localhost:8080 \
  pnpm --filter web dev
  ```

- Type check: `pnpm --filter web exec tsc --noEmit`. Production build: `pnpm --filter web build`.

## Environment

- `DATABASE_URL`: Postgres connection string.
- `COMPAIR_STORAGE`: blob store shared with the worker and the Go service.
  - `file:///abs/dir`: key `glb/<sha>` is the file `<dir>/glb/<sha>`.
  - `s3://bucket?endpoint=host:9000&secure=false` with `S3_ACCESS_KEY` and `S3_SECRET_KEY`.
- `COMPAIR_API_URL`: Go service base URL, default `http://localhost:8080`.
- `COMPAIR_MAX_UPLOAD_BYTES`: upload limit, default 200 MB.

## Routes

- `/` projects and assemblies. `/p/[slug]` one project.
- `/p/[slug]/a/[assemblyId]` revisions, STEP upload, compare picker, comparisons.
- `/p/[slug]/a/[assemblyId]/r/[seq]?sel=<path>` revision workbench. `path` is the component
  instance ids from the root joined by `.`.
- `/p/[slug]/a/[assemblyId]/compare/[comparisonId]?change=<id>&sel=h:<path>` change review.
  `h:` and `b:` select an occurrence in the head or base revision.
- API route handlers live under `app/api`. Request and response types are in
  `lib/contracts.ts`. `/api/revisions/[id]/stream`, `/api/revisions/[id]/state` and
  `/api/comparisons/[id]/report` pass through to the Go service.

## Notes

- Uploads: the STEP file is the raw request body, with the label and file name in the
  `x-compair-label` and `x-compair-filename` headers. The body is streamed to a temporary file
  while it is hashed, so large files are not held in memory.
- Review decisions are append-only. A decision names the decision it replaces; if someone
  else decided first the API answers 409 and the page offers a reload. Accepting is refused
  when a newer ready revision of the assembly exists.
- Meshes are served from `/api/meshes/[sha]` with an immutable cache header. Each mesh is
  downloaded once and drawn with one instanced mesh per geometry.
- The whole occurrence tree is loaded with the page. Tested with 11,055 occurrences; much
  larger assemblies would need the tree loaded level by level.
- Docker: `docker build -f apps/web/Dockerfile .` from the repository root. The image runs
  as a non-root user (uid 1001); a `file://` blob directory mounted into it must be writable
  by that user. The local Compose stack uses this image. See [development](../../docs/development.md) for startup and smoke checks.
