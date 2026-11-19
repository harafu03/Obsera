#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."

npm ci
if [[ ! -e .env ]]; then cp .env.example .env; fi
docker compose up -d --wait mysql
echo 'Obsera initialized. Run npm run dev.'
