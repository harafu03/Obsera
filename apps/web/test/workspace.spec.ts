import { randomBytes, randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';

test('registers, signs in, opens a new domain, and configures Discord', async ({ page }) => {
  const email = `${randomUUID()}@example.com`;
  const password = 'obsera123';
  await page.goto('/register');
  await page.getByLabel('이메일').fill(email);
  await page.getByLabel('비밀번호', { exact: true }).fill(password);
  await page.getByLabel('비밀번호 확인').fill('mismatch9');
  await page.getByLabel('전화번호').fill('+1 202 555 0143');
  await page.getByRole('button', { name: '가입하기' }).click();
  await expect(page.getByRole('alert')).toHaveText('비밀번호가 일치하지 않습니다.');
  await page.getByLabel('비밀번호 확인').fill(password);
  await page.getByRole('button', { name: '가입하기' }).click();
  await expect(page.getByRole('heading', { name: '대시보드' })).toBeVisible();

  await page.getByRole('button', { name: '로그아웃' }).click();
  await expect(page).toHaveURL(/\/login$/);
  await page.getByLabel('이메일').fill(email);
  await page.getByLabel('비밀번호', { exact: true }).fill(password);
  await page.getByRole('button', { name: '로그인' }).click();

  await page.getByRole('link', { name: '도메인 등록' }).click();
  await expect(page.getByText('등록 도메인 0 / 3')).toBeVisible();
  await page.getByRole('textbox', { name: '도메인' }).fill('https://monitor.example.com/path');
  await page.getByRole('button', { name: '관제 시작' }).click();
  await expect(page.getByRole('heading', { name: 'monitor.example.com' })).toBeVisible();
  await expect(page.getByText('첫 검사 결과를 기다리는 중입니다.')).toBeVisible();
  await page.getByRole('button', { name: 'SSL', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'SSL 최근 검사' })).toBeVisible();
  await page.getByRole('link', { name: '장애 이력' }).click();
  await expect(page.getByText('기록된 장애가 없습니다.')).toBeVisible();

  await page.getByRole('link', { name: '알림 설정' }).click();
  await page.getByLabel('Webhook URL').fill(
    `https://discord.com/api/webhooks/123456789012345/${randomBytes(32).toString('base64url')}`,
  );
  await page.getByRole('button', { name: '채널 등록' }).click();
  await page.getByRole('button', { name: '연결 테스트' }).click();
  await expect(page.getByText(/테스트를 예약했습니다/)).toBeVisible();
  await page.reload();
  await expect(page.getByRole('heading', { name: '알림 설정' })).toBeVisible();
  await expect(page.getByRole('button', { name: '비활성화' })).toBeVisible();
});
