#!/bin/sh
# Runs inside one image of the matrix (spec-link S216). Needs python3 (added on Alpine) and the folders /t (this suite), /helper (the checkout under test, read only).
set -eu
if ! command -v python3 >/dev/null 2>&1; then
  if command -v apk >/dev/null 2>&1; then apk add --no-cache python3 >/dev/null; else apt-get update >/dev/null && apt-get install -y python3 >/dev/null; fi
fi
exec python3 /t/in_container/cases.py
