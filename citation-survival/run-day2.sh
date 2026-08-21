#!/bin/bash
# Day-2 capture + compare. Safe to re-run: capture overwrites only its own label.
set -euo pipefail
cd "$(dirname "$0")/.."

LABEL="${1:-day2}"
LOG="citation-survival/snapshots/${LABEL}-run.log"

if [ ! -f .env ]; then echo "FATAL: .env missing (needs EXA_API_KEY)" >&2; exit 1; fi
set -a; . ./.env; set +a
if [ -z "${EXA_API_KEY:-}" ]; then echo "FATAL: EXA_API_KEY empty" >&2; exit 1; fi
if [ ! -f "citation-survival/snapshots/day1.json.gz" ]; then
  echo "FATAL: day1 snapshot missing, nothing to compare against" >&2; exit 1
fi

{
  echo "=== run $(date -u '+%Y-%m-%d %H:%M UTC') label=${LABEL} ==="
  node citation-survival/capture.mjs "$LABEL"
  echo
  echo "=== COMPARE day1 vs ${LABEL} ==="
  node citation-survival/compare.mjs day1 "$LABEL"
} 2>&1 | tee "$LOG"

echo "log: $LOG"
