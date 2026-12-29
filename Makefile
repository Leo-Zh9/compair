GO ?= go
PY := workers/geometry/.venv/bin/python
FREECAD ?= /Applications/FreeCAD.app/Contents/Resources/bin/freecadcmd
export COMPAIR_GEOM ?= $(CURDIR)/workers/geometry/.venv/bin/compair-geom
export COMPAIR_CACHE ?= $(CURDIR)/.data/cache
BENCH_DB := postgres://compair@localhost:55432/compair_bench

.PHONY: samples setup pg migrate build test fixtures workloads datasets bench-a bench-b bench-c bench-d up down smoke

# Local tools: Python worker venv, Go binaries, node packages.
setup: $(PY) build
	pnpm install --frozen-lockfile

$(PY): workers/geometry/pyproject.toml
	uv venv -q --allow-existing -p 3.12 workers/geometry/.venv
	uv pip install -q -p $(PY) -e 'workers/geometry[dev]'

build:
	cd services/api && $(GO) build -o bin/ ./cmd/...

# Project-local PostgreSQL 16 (data in .pgdata), then migrations.
pg:
	@./scripts/pg.sh >/dev/null

migrate: pg
	DATABASE_URL=$$(./scripts/pg.sh) pnpm db:migrate

test: build pg
	cd services/api && $(GO) vet ./... && $(GO) test ./...
	cd workers/geometry && .venv/bin/python -m pytest -q tests

# Controlled CAD fixtures from FreeCAD (committed) and benchmark workloads (not committed).
fixtures:
	COMPAIR_FIXTURES_OUT=$(CURDIR)/fixtures/controlled $(FREECAD) fixtures/generator/run.py
	$(FREECAD) fixtures/generator/interference.py

workloads:
	$(FREECAD) fixtures/generator/workloads.py

datasets:
	python3 -I datasets/fetch.py

# The samples on the site: geometry, reports and the numbers in their index. A Go test fails when the
# reports are not what this version of the engine says.
samples: build
	site/scripts/build-samples.sh

bench-a: build
	services/api/bin/bench-match

bench-b: build migrate workloads
	DATABASE_URL=$$(./scripts/pg.sh) services/api/bin/bench-incremental

bench-c: build workloads
	services/api/bin/bench-interference

bench-d: build pg
	createdb -h localhost -p 55432 -U compair compair_bench 2>/dev/null || true
	DATABASE_URL=$(BENCH_DB) pnpm db:migrate
	DATABASE_URL=$(BENCH_DB) services/api/bin/bench-db

# Full stack in Docker: PostgreSQL, Kafka, S3 storage, migrations, Go service,
# geometry workers, web app and Prometheus.
up:
	test -f .env || cp .env.example .env
	docker compose up -d --build --wait

down:
	docker compose down

smoke:
	./scripts/smoke.sh
