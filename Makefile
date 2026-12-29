GO ?= go
PY := workers/geometry/.venv/bin/python
FREECAD ?= /Applications/FreeCAD.app/Contents/Resources/bin/freecadcmd
export COMPAIR_GEOM ?= $(CURDIR)/workers/geometry/.venv/bin/compair-geom
export COMPAIR_CACHE ?= $(CURDIR)/.data/cache

.PHONY: samples setup build test fixtures workloads datasets bench-a bench-c

# Local tools: Python worker venv and Go binaries.
setup: $(PY) build

$(PY): workers/geometry/pyproject.toml
	uv venv -q --allow-existing -p 3.12 workers/geometry/.venv
	uv pip install -q -p $(PY) -e 'workers/geometry[dev]'

build:
	cd services/api && $(GO) build -o bin/ ./cmd/...

test: build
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

bench-c: build workloads
	services/api/bin/bench-interference
