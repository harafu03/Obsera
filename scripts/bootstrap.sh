#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
mkdir -p apps
if [ ! -f apps/api/package.json ]; then
  (cd apps && npx --yes @nestjs/cli@10 new api --package-manager npm --skip-git --skip-install)
fi
if [ ! -f apps/web/package.json ]; then
  npm create vite@latest apps/web -- --template vue-ts
fi
npm install
npm install -w apps/api @nestjs/config @nestjs/typeorm typeorm mysql2 @nestjs/schedule class-validator class-transformer
cp -n .env.example .env || true
docker compose up -d mysql
echo 'Obsera initialized. Run: npm run dev'
