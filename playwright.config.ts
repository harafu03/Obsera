import { randomBytes } from 'node:crypto';
import { defineConfig } from '@playwright/test';

const externalUrl = process.env.OBSERA_E2E_URL;

export default defineConfig({
  testDir: './apps/web/test',
  workers: 1,
  use: { baseURL: externalUrl ?? 'http://localhost:5173', browserName: 'chromium' },
  webServer: externalUrl ? undefined : {
    command: 'npm run dev',
    url: 'http://localhost:5173/api/v1/health/ready',
    timeout: 120000,
    env: {
      WORKERS_DISABLED: 'true',
      WEB_ORIGIN: 'http://localhost:5173',
      WEBHOOK_KEY: randomBytes(32).toString('base64'),
    },
  },
});
