PY ?= $(CURDIR)/.venv/bin/python

.PHONY: setup test lint scenarios api web dev build-lambda deploy smoke destroy

setup:            ## create the Python venv and install frontend deps
	python3 -m venv .venv && $(PY) -m pip install -q -r backend/requirements-dev.txt
	cd frontend && npm ci

test:             ## backend tests + scenario freshness check + frontend typecheck/tests
	cd backend && $(PY) -m pytest
	$(PY) scripts/build_scenarios.py --check
	cd frontend && npm run typecheck && npm test

lint:
	cd backend && $(PY) -m ruff check src tests ../scripts

scenarios:        ## regenerate bundled scenarios
	$(PY) scripts/build_scenarios.py

api:              ## run the API locally on :8000 (in-memory store, in-process comparison)
	cd backend && PYTHONPATH=src $(PY) -m uvicorn snowcare.api.app:app --reload --port 8000

web:              ## run the web app on :5173 (proxies /api to :8000)
	cd frontend && npm run dev

build-lambda:
	bash scripts/build_lambda.sh

deploy:           ## deploy everything to AWS (needs AWS CLI credentials)
	bash scripts/deploy.sh

smoke:            ## make smoke URL=https://xxxx.cloudfront.net
	$(PY) scripts/smoke.py $(URL)

destroy:
	bash scripts/destroy.sh
