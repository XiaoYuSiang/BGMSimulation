# ==============================================================================
# BGMSimulation Project Makefile & Quick Agent Reference
# ------------------------------------------------------------------------------
# Repo     : https://github.com/XiaoYuSiang/BGMSimulation
# Purpose  : 3D Binaural Soundscape Studio + Embedded Music Reverb Deck
# Runtime  : Python 3.10+ stdlib only + Vanilla JS ES Modules + Web Audio API
# For AI   : Read `AGENTS.md` and `db/manifest.json` FIRST before editing code.
#            Always run `make validate` and `make test` after any change.
# ==============================================================================

PYTHON ?= python
PORT   ?= 8765

.PHONY: help run headless sync-db validate summary test icon build clean

help:
	@echo "BGMSimulation Commands:"
	@echo "  make run       - Sync DB, auto-detect hardware, launch native App window"
	@echo "  make headless  - Start local server without GUI window (PORT=$(PORT))"
	@echo "  make sync-db   - Rebuild db/bgmsim.sqlite & compact db/manifest.json"
	@echo "  make validate  - Validate all JSON schemas, cross-refs, and min counts"
	@echo "  make summary   - Print low-token catalog summary"
	@echo "  make test      - Validate DB and run all 5 integration tests"
	@echo "  make icon      - Regenerate assets/app_icon.ico"
	@echo "  make build     - Build standalone executable via PyInstaller into dist/"
	@echo "  make clean     - Remove temporary build artifacts and logs"

run: sync-db
	$(PYTHON) app_launcher.py --port $(PORT)

headless: sync-db
	$(PYTHON) app_launcher.py --no-window --port $(PORT)

sync-db:
	$(PYTHON) tools/db_manager.py sync-sqlite

validate:
	$(PYTHON) tools/db_manager.py validate

summary:
	$(PYTHON) tools/db_manager.py summary

test: validate
	$(PYTHON) tests/test_db_and_server.py

icon:
	$(PYTHON) build/make_icon.py

build:
	$(PYTHON) build/build_app.py

clean:
	$(PYTHON) -c "import shutil, pathlib; [shutil.rmtree(p, ignore_errors=True) for p in ('build_tmp', 'dist', 'logs', 'browser_profile') if pathlib.Path(p).exists()]"
