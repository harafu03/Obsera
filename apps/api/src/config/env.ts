import { resolve } from 'node:path';

export const envFiles = [
  resolve(process.cwd(), '.env'),
  resolve(__dirname, '../../../../.env'),
];

export function validateEnv(env: Record<string, unknown>) {
  const production = env.NODE_ENV === 'production';
  for (const name of ['PORT', 'DB_PORT']) {
    const value = Number(env[name] ?? (name === 'PORT' ? 3000 : 3306));
    if (!Number.isInteger(value) || value < 1 || value > 65535)
      throw new Error(`Invalid ${name}`);
  }
  if (production) {
    for (const name of [
      'DB_HOST',
      'DB_USER',
      'DB_NAME',
      'DB_PASSWORD',
      'JWT_SECRET',
      'WEB_ORIGIN',
    ]) {
      if (!env[name]) throw new Error(`Missing ${name}`);
    }
    if (String(env.JWT_SECRET).length < 32)
      throw new Error('JWT_SECRET must be at least 32 characters');
    if (new URL(String(env.WEB_ORIGIN)).protocol !== 'https:')
      throw new Error('WEB_ORIGIN must use HTTPS');
  }
  return env;
}
