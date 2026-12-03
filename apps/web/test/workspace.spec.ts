import { randomBytes, randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';

test('registers, signs in, opens a new domain, and configures Discord', async ({ page }) => {
  test.setTimeout(90000);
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
  await expect(page.getByText('표시할 도메인이 없습니다.')).toBeVisible();
  await expect(page.getByText('실시간 연결됨', { exact: true })).toBeVisible();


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
  await expect(page.getByText('최근 24시간 평균 HTTP 응답 데이터 없음')).toBeVisible();
  await page.getByRole('button', { name: 'SSL', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'SSL 최근 검사' })).toBeVisible();
  await page.getByRole('link', { name: '장애 이력' }).click();
  await expect(page.getByText('기록된 장애가 없습니다.')).toBeVisible();

  await page.getByRole('link', { name: '알림 설정' }).click();
  await expect(page.getByText(/채널 설정 → 연동 → 웹후크/)).toBeVisible();
  await page.getByLabel('Webhook URL').fill(
    `https://discord.com/api/webhooks/123456789012345/${randomBytes(32).toString('base64url')}`,
  );
  await page.getByRole('button', { name: '채널 등록' }).click();
  await page.route('**/api/v1/notification-channels/*/test', (route) =>
    route.fulfill({ status: 201, json: { queued: true } }));
  await page.getByRole('button', { name: '테스트 알림 보내기' }).click();
  await expect(page.getByText(/테스트를 예약했습니다/)).toBeVisible();
  await expect(page.getByText(/채널 설정 → 연동 → 웹후크/)).toHaveCount(0);
  await page.reload();
  await expect(page.getByRole('heading', { name: '알림 설정' })).toBeVisible();
  await expect(page.getByRole('button', { name: '비활성화' })).toBeVisible();

  await page.setViewportSize({ width: 390, height: 844 });
  let socketAllowed = false;
  await page.route('**/socket.io/**', (route) => socketAllowed ? route.continue() : route.abort());
  await page.route('**/api/v1/dashboard/summary', (route) =>
    route.fulfill({ status: 503, json: { message: '대시보드 조회 실패' } }), { times: 1 });
  await page.getByRole('link', { name: '대시보드' }).click();
  await expect(page.getByRole('alert')).toContainText('대시보드 조회 실패');
  await page.getByRole('button', { name: '다시 시도' }).click();
  const table = page.getByRole('region', { name: '도메인 상태 표' });
  await expect(table.getByRole('link', { name: 'monitor.example.com' })).toBeVisible();
  await expect(table.getByText('검사 대기', { exact: true })).toBeVisible();
  await expect(page.getByRole('region', { name: '관제 요약' })).toContainText('등록 도메인');
  await expect(page.getByText('선택 기간에 수집된 HTTP 검사 결과가 없습니다.')).toBeVisible();
  await expect(page.getByText('관측된 검사 기준 데이터 없음 · 성공 0 / 검사 0')).toBeVisible();
  await expect(page.getByText('실시간 연결 끊김 · 자동 갱신 중', { exact: true })).toBeVisible();
  const synchronized = page.waitForResponse('**/api/v1/dashboard/summary');
  socketAllowed = true;
  await expect(page.getByText('실시간 연결됨', { exact: true })).toBeVisible({ timeout: 12000 });
  expect((await synchronized).ok()).toBe(true);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);

  const end = new Date().toISOString();
  const recent = new Date(Date.parse(end) - 6 * 60000).toISOString();
  const timelineStart = new Date(Date.parse(end) - 86400000).toISOString();
  const requests: string[] = [];
  await page.route('**/api/v1/dashboard/http-history?**', (route) => {
    const period = new URL(route.request().url()).searchParams.get('period');
    requests.push(period ?? '');
    const hour = period === '1h';
    const start = hour ? new Date(Date.parse(end) - 3600000).toISOString() : timelineStart;
    return route.fulfill({
      json: {
        start, end, timelineStart, gapMs: 600000, averageMs: hour ? 42 : 52.5,
        uptime: 100, successes: 2, eligibleSamples: 2,
        points: [
          ...(!hour ? [{ checked_at: timelineStart, duration_ms: 63, outcome: 'SUCCESS' }] : []),
          { checked_at: recent, duration_ms: 42, outcome: 'SUCCESS' },
        ],
        timeline: [
          { start: timelineStart, end: recent, status: 'NO_DATA', incidentId: null },
          { start: recent, end, status: 'UP', incidentId: null },
        ],
      },
    });
  });
  await page.getByRole('button', { name: '1시간', exact: true }).click();
  await expect(page.getByText('최근 1시간 평균 HTTP 응답 42 ms · 실패 0회')).toBeVisible();
  await expect(page.getByRole('img', { name: '시간별 HTTP 응답시간 차트' })).toBeVisible();
  await expect(page.getByText('관측된 검사 기준 100% · 성공 2 / 검사 2')).toBeVisible();
  await expect(page.getByRole('button', { name: /^데이터 없음 · / })).toBeVisible();
  await page.getByRole('button', { name: /^정상 · / }).focus();

  await page.getByRole('button', { name: '24시간', exact: true }).click();
  await expect(page.getByText('최근 24시간 평균 HTTP 응답 52.5 ms · 실패 0회')).toBeVisible();
  await expect(page.getByRole('img', { name: '시간별 HTTP 응답시간 차트' })).toBeVisible();
  expect(requests).toEqual(expect.arrayContaining(['1h', '24h']));

  await table.getByRole('link', { name: 'monitor.example.com' }).click();
  await expect(page.getByText('최근 24시간 평균 HTTP 응답 52.5 ms')).toBeVisible();
  await expect(page.getByRole('img', { name: '시간별 HTTP 응답시간 차트' })).toBeVisible();
  await page.getByRole('button', { name: '1시간', exact: true }).click();
  await expect(page.getByText('최근 1시간 평균 HTTP 응답 42 ms')).toBeVisible();
  await expect(page.getByRole('img', { name: '시간별 HTTP 응답시간 차트' })).toBeVisible();

  await page.getByRole('link', { name: '도메인 목록' }).click();
  await expect(page.getByText('최근 7일 가동률 · 관측된 검사 기준 데이터 없음')).toBeVisible();
  await expect(page.getByText('최근 7일 평균 HTTP 응답 데이터 없음')).toBeVisible();
});
