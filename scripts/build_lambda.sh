#!/usr/bin/env bash
# Build the Lambda package into build/lambda with Linux x86_64 wheels for Python 3.12,
# so it works no matter which OS you deploy from (no Docker or SAM CLI needed).
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
OUT="$ROOT/build/lambda"
PY="${PYTHON:-python3}"
rm -rf "$OUT" && mkdir -p "$OUT"
"$PY" -m pip install --quiet --disable-pip-version-check \
  --platform manylinux2014_x86_64 --implementation cp --python-version 3.12 \
  --only-binary=:all: --target "$OUT" -r "$ROOT/backend/requirements.txt"
cp -R "$ROOT/backend/src/snowcare" "$OUT/"
find "$OUT" -name "__pycache__" -type d -prune -exec rm -rf {} +
rm -rf "$OUT"/*.dist-info/RECORD 2>/dev/null || true
echo "Lambda package: $OUT ($(du -sh "$OUT" | cut -f1))"
