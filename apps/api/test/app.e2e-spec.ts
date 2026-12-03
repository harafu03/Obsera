import { Test } from '@nestjs/testing';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { randomBytes, randomUUID } from 'node:crypto';
import * as request from 'supertest';
import { io, Socket } from 'socket.io-client';
import { DataSource } from 'typeorm';
import { AppModule } from '../src/app.module';
import { Checkers } from '../src/checks/checkers';
import { CheckWorker } from '../src/checks/worker';
import {
  Discord,
  NotificationWorker,
} from '../src/notifications/notifications';
import { Realtime } from '../src/realtime/realtime';
import { ApiErrors } from '../src/common/errors';

jest.setTimeout(30000);

process.env.WORKERS_DISABLED = 'true';
process.env.WEBHOOK_KEY = randomBytes(32).toString('base64');

describe('Obsera HTTP API (MySQL)', () => {
  let app: INestApplication;
  const workerEmail = `${randomUUID()}@example.com`;
  const emails = [`${randomUUID()}@example.com`, `${randomUUID()}@example.com`];
  const password = 'obsera123';
  const registration = (email: string) => ({
    email,
    password,
    passwordConfirmation: password,
    phoneNumber: '+1 (202) 555-0143',
  });
  const ip = `2001:db8:${randomBytes(2).toString('hex')}:${randomBytes(2).toString('hex')}::1`;
  const api = (path: string) => `/api/v1${path}`;

  beforeAll(async () => {
    const module = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(Checkers)
      .useValue({ run: jest.fn() })
      .compile();
    app = module.createNestApplication();
    app.getHttpAdapter().getInstance().set('trust proxy', 'loopback');
    app.setGlobalPrefix('api/v1');
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
      }),
    );
    app.useGlobalFilters(new ApiErrors());
    await app.listen(0, '127.0.0.1');
  });

  afterAll(async () => {
    if (!app) return;
    const db = app.get(DataSource);
    try {
      await db.query(
        `DELETE o FROM organizations o JOIN organization_members m ON m.organization_id=o.id
        JOIN users u ON u.id=m.user_id WHERE u.email IN (?,?,?)`,
        [...emails, workerEmail],
      );
      await db.query('DELETE FROM users WHERE email IN (?,?,?)', [
        ...emails,
        workerEmail,
      ]);
    } finally {
      await app.close();
    }
  });

  it('validates registration, creates FREE accounts, enforces concurrent quota, and revokes reused refresh sessions', async () => {
    const http = request(app.getHttpServer());
    await http.get(api('/health/ready')).expect(200);
    await http
      .post(api('/auth/register'))
      .set('X-Forwarded-For', ip)
      .send({ ...registration(emails[0]), password: 'obsera12' })
      .expect(400);
    await http
      .post(api('/auth/register'))
      .set('X-Forwarded-For', ip)
      .send({ ...registration(emails[0]), passwordConfirmation: 'mismatch9' })
      .expect(400)
      .expect(({ body }) => {
        expect(body.code).toBe('PASSWORD_MISMATCH');
      });
    await http
      .post(api('/auth/register'))
      .set('X-Forwarded-For', ip)
      .send({ ...registration(emails[0]), phoneNumber: 'invalid' })
      .expect(400);
    await http
      .post(api('/auth/login'))
      .set('Origin', 'https://untrusted.example.com')
      .set('Sec-Fetch-Site', 'cross-site')
      .send({ email: emails[0], password })
      .expect(403);
    const tokens: string[] = [];
    const cookies: string[] = [];
    for (const email of emails) {
      await http
        .post(api('/auth/register'))
        .set('X-Forwarded-For', ip)
        .send(registration(email))
        .expect(201);
      const login = await http
        .post(api('/auth/login'))
        .set('X-Forwarded-For', ip)
        .set('Origin', 'https://obsera-dev.example.com')
        .set('Sec-Fetch-Site', 'same-origin')
        .send({ email, password })
        .expect(200);
      tokens.push(`Bearer ${login.body.accessToken}`);
      cookies.push(login.headers['set-cookie'][0].split(';')[0]);
    }
    await http
      .post(api('/auth/register'))
      .set('X-Forwarded-For', ip)
      .send(registration(emails[0]))
      .expect(409);
    const first = (path: string) =>
      http.get(api(path)).set('Authorization', tokens[0]);
    expect((await first('/auth/me').expect(200)).body).toMatchObject({
      phone_number: '+12025550143',
      is_verified: true,
    });
    expect((await first('/organizations').expect(200)).body[0]).toMatchObject({
      plan: 'FREE',
      role: 'OWNER',
    });
    expect((await first('/projects').expect(200)).body[0].name).toBe('Default');
    const firstOrg = (await first('/organizations').expect(200)).body[0].id;
    const address = await app.getUrl();
    const sockets = [...tokens.map((token) => token.slice(7)), 'invalid'].map(
      (token) =>
        io(address, {
          autoConnect: false,
          transports: ['websocket'],
          reconnection: false,
          auth: { token },
        }),
    );
    const [allowed, outsider, rejected] = sockets;
    const connect = (socket: Socket) =>
      new Promise<void>((resolve, reject) => {
        socket.once('connect', resolve);
        socket.once('connect_error', reject);
        socket.connect();
      });
    try {
      await expect(connect(rejected)).rejects.toThrow('Unauthorized');
      await Promise.all([connect(allowed), connect(outsider)]);
      const leaked = jest.fn();
      outsider.on('monitor.check.completed', leaked);
      const received = new Promise((resolve) =>
        allowed.once('monitor.check.completed', resolve),
      );
      app.get(Realtime).emit(firstOrg, 'monitor.check.completed', {
        monitorId: 'integration',
      });
      await expect(received).resolves.toEqual({ monitorId: 'integration' });
      expect(leaked).not.toHaveBeenCalled();
    } finally {
      for (const socket of sockets) socket.disconnect();
    }

    const registerDomain = (domain: string) =>
      http
        .post(api('/domains'))
        .set('Authorization', tokens[0])
        .send({ domain });
    const results = await Promise.all(
      ['a.example.com', 'b.example.com', 'c.example.com', 'd.example.com'].map(
        registerDomain,
      ),
    );
    expect(results.map((result) => result.status).sort()).toEqual([
      201, 201, 201, 409,
    ]);
    expect(results.find((result) => result.status === 409).body).toMatchObject({
      code: 'DOMAIN_LIMIT_EXCEEDED',
      limit: 3,
      current: 3,
    });
    const domain = results.find((result) => result.status === 201).body;
    await registerDomain(`https://${domain.hostname.toUpperCase()}/path`)
      .expect(409)
      .expect(({ body }) => {
        expect(body.code).toBe('DOMAIN_EXISTS');
      });
    expect(
      (await first(`/domains/${domain.id}/monitors`).expect(200)).body,
    ).toHaveLength(4);
    await http
      .get(api(`/domains/${domain.id}`))
      .set('Authorization', tokens[1])
      .expect(404);
    await http
      .get(api(`/dashboard/http-history?domainId=${domain.id}&period=1h`))
      .set('Authorization', tokens[1])
      .expect(404);
    const emptyHistory = await first(
      `/dashboard/http-history?domainId=${domain.id}&period=7d`,
    ).expect(200);
    expect(emptyHistory.body).toMatchObject({
      points: [],
      averageMs: null,
      uptime: null,
      successes: 0,
      eligibleSamples: 0,
      timeline: [{ status: 'NO_DATA' }],
    });
    await http
      .delete(api(`/domains/${domain.id}`))
      .set('Authorization', tokens[0])
      .expect(204);
    await registerDomain(domain.hostname).expect(201);
    const db = app.get(DataSource);
    await db.query(
      `UPDATE monitors m JOIN domains d ON d.id=m.domain_id JOIN organization_members r
      ON r.organization_id=d.organization_id JOIN users u ON u.id=r.user_id SET m.enabled=0 WHERE u.email=?`,
      [emails[0]],
    );
    const rotated = await http
      .post(api('/auth/refresh'))
      .set('Cookie', cookies[0])
      .expect(200);
    await http.post(api('/auth/refresh')).set('Cookie', cookies[0]).expect(401);
    await http
      .get(api('/auth/me'))
      .set('Authorization', `Bearer ${rotated.body.accessToken}`)
      .expect(401);
    const changePassword = (nextPassword: string) =>
      http
        .patch(api('/auth/password'))
        .set('Authorization', tokens[1])
        .send({ currentPassword: password, password: nextPassword });
    await changePassword('obsera12').expect(400);
    await changePassword('newpass99').expect(204);
    await http
      .post(api('/auth/login'))
      .set('X-Forwarded-For', ip)
      .send({ email: emails[1], password: 'newpass99' })
      .expect(200);
  });

  it('persists check results, opens and resolves one incident, and records transactional notifications', async () => {
    const http = request(app.getHttpServer());
    await http
      .post(api('/auth/register'))
      .set('X-Forwarded-For', ip)
      .send(registration(workerEmail))
      .expect(201);
    const login = await http
      .post(api('/auth/login'))
      .set('X-Forwarded-For', ip)
      .send({ email: workerEmail, password })
      .expect(200);
    const token = `Bearer ${login.body.accessToken}`;
    const response = await http
      .post(api('/domains'))
      .set('Authorization', token)
      .send({ domain: 'worker.example.com' })
      .expect(201);
    const db = app.get(DataSource);
    const id = response.body.id;
    await db.query(
      "UPDATE monitors SET enabled=0 WHERE domain_id=? AND type!='HTTP'",
      [id],
    );
    const [domain] = await db.query(
      'SELECT organization_id FROM domains WHERE id=?',
      [id],
    );
    const discord = app.get(Discord);
    const sender = jest
      .spyOn(discord, 'send')
      .mockResolvedValue({ status: 204, delay: 0 });
    const webhook = `https://discord.com/api/webhooks/123456789012345/${randomBytes(32).toString('base64url')}`;
    const channel = await http
      .post(api('/notification-channels'))
      .set('Authorization', token)
      .send({ name: 'Discord', webhook })
      .expect(201);
    expect(Object.keys(channel.body).sort()).toEqual(['enabled', 'id', 'name']);
    const [stored] = await db.query(
      'SELECT encrypted_url FROM notification_channels WHERE id=?',
      [channel.body.id],
    );
    expect(stored.encrypted_url.includes(Buffer.from(webhook))).toBe(false);
    const [monitor] = await db.query(
      "SELECT id FROM monitors WHERE domain_id=? AND type='HTTP'",
      [id],
    );
    const checkers = app.get(Checkers);
    const worker = app.get(CheckWorker);
    for (const [index, expected] of [
      'DEGRADED',
      'DEGRADED',
      'DOWN',
      'DOWN',
      'RECOVERING',
      'UP',
    ].entries()) {
      await db.query(
        'UPDATE monitors SET next_check_at=DATE_SUB(UTC_TIMESTAMP(3),INTERVAL ? SECOND) WHERE id=?',
        [index + 1, monitor.id],
      );
      jest.mocked(checkers.run).mockResolvedValue({
        outcome: index < 4 ? 'FAILURE' : 'SUCCESS',
        duration: 30,
        details: { status: index < 4 ? 503 : 200 },
      });
      await worker.processOne();
      const [after] = await db.query(
        'SELECT status,TIMESTAMPDIFF(SECOND,last_checked_at,next_check_at) AS seconds FROM monitors WHERE id=?',
        [monitor.id],
      );
      expect(after.status).toBe(expected);
      expect(Number(after.seconds)).toBe(300);
    }
    const incidents = await http
      .get(api(`/incidents?domainId=${id}`))
      .set('Authorization', token)
      .expect(200);
    expect(incidents.body).toHaveLength(1);
    expect(incidents.body[0]).toMatchObject({
      cause: 'HTTP 503',
      resolved_at: expect.any(String),
    });
    const metrics = await http
      .get(api(`/domains/${id}/metrics`))
      .set('Authorization', token)
      .expect(200);
    expect(Number(metrics.body.samples)).toBe(6);
    expect(metrics.body.uptime).toBeCloseTo(100 / 3);
    const outbox = await db.query(
      `SELECT o.event_key FROM notification_outbox o JOIN notification_channels c
      ON c.id=o.channel_id WHERE c.organization_id=? ORDER BY o.id`,
      [domain.organization_id],
    );
    expect(outbox.map((row) => row.event_key.split(':').at(-1))).toEqual([
      'open',
      'resolved',
    ]);
    const rollups = await db.query(
      'SELECT SUM(samples) AS samples FROM metric_rollups WHERE monitor_id=?',
      [monitor.id],
    );
    expect(Number(rollups[0].samples)).toBe(6);
    const list = await http
      .get(api('/domains'))
      .set('Authorization', token)
      .expect(200);
    expect(Number(list.body[0].uptime)).toBeCloseTo(100 / 3);
    const dashboard = await http
      .get(api('/dashboard/summary'))
      .set('Authorization', token)
      .expect(200);
    expect(Number(dashboard.body.incidents)).toBe(1);
    await db.query(
      "UPDATE monitors SET status='UP' WHERE domain_id=? AND type IN ('SSL','DNS')",
      [id],
    );
    await db.query(
      "UPDATE monitors SET status='UNKNOWN' WHERE domain_id=? AND type='DOMAIN_EXPIRY'",
      [id],
    );
    const headers = { Authorization: token };
    const summary = () =>
      http.get(api('/dashboard/summary')).set(headers).expect(200);
    expect((await summary()).body).toMatchObject({
      domains: 1,
      up: 1,
      down: 0,
      other: 0,
    });
    const table = await http
      .get(api('/domains?window=24h'))
      .set(headers)
      .expect(200);
    expect(table.body[0]).toMatchObject({
      status: 'UP',
      ssl_status: 'UP',
      dns_status: 'UP',
      rdap_status: 'UNKNOWN',
    });
    const historyUrl = api(`/dashboard/http-history?domainId=${id}&period=1h`);
    const history = await http.get(historyUrl).set(headers).expect(200);
    expect(history.body.points).toHaveLength(6);
    expect(
      history.body.points.filter((sample) => sample.outcome === 'FAILURE'),
    ).toEqual(
      Array.from({ length: 4 }, () =>
        expect.objectContaining({ duration_ms: null }),
      ),
    );
    expect(history.body).toMatchObject({
      averageMs: 30,
      successes: 2,
      eligibleSamples: 6,
    });
    expect(history.body.uptime).toBeCloseTo(100 / 3);
    expect(Number(table.body[0].average_ms)).toBe(history.body.averageMs);
    expect(Number(list.body[0].average_ms)).toBe(
      Number(metrics.body.averageMs),
    );
    await db.query(
      `INSERT INTO check_runs (monitor_id,scheduled_at,checked_at,outcome,duration_ms,details)
      VALUES (?,DATE_SUB(UTC_TIMESTAMP(3),INTERVAL 2 DAY),DATE_SUB(UTC_TIMESTAMP(3),INTERVAL 2 DAY),'SUCCESS',60,JSON_OBJECT())`,
      [monitor.id],
    );
    const longerHistory = await http
      .get(api(`/dashboard/http-history?domainId=${id}&period=7d`))
      .set(headers)
      .expect(200);
    expect(longerHistory.body.points).toHaveLength(7);
    expect(longerHistory.body.averageMs).toBe(40);
    expect(history.body.timeline[0].status).toBe('NO_DATA');
    expect(longerHistory.body.uptime).toBe(history.body.uptime);
    const retainedMetrics = await http
      .get(api(`/domains/${id}/metrics`))
      .set(headers)
      .expect(200);
    expect(Number(retainedMetrics.body.averageMs)).toBe(
      longerHistory.body.averageMs,
    );

    await db.query(
      `UPDATE check_runs SET checked_at=DATE_SUB(checked_at,INTERVAL 2 DAY)
      WHERE monitor_id=? AND outcome='FAILURE'`,
      [monitor.id],
    );
    await db.query(
      `INSERT INTO check_runs (monitor_id,scheduled_at,checked_at,outcome,details)
      VALUES (?,UTC_TIMESTAMP(3),UTC_TIMESTAMP(3),'UNKNOWN',JSON_OBJECT())`,
      [monitor.id],
    );
    const observed = await http.get(historyUrl).set(headers).expect(200);
    expect(observed.body).toMatchObject({
      uptime: 100,
      successes: 2,
      eligibleSamples: 2,
      timeline: expect.arrayContaining([
        expect.objectContaining({ status: 'NO_DATA' }),
        expect.objectContaining({ status: 'UP' }),
      ]),
    });
    const observedTable = await http
      .get(api('/domains?window=24h'))
      .set(headers)
      .expect(200);
    expect(observedTable.body[0]).toMatchObject({
      status: 'UP',
      rdap_status: 'UNKNOWN',
    });
    expect(Number(observedTable.body[0].uptime)).toBe(100);
    expect(Number(observedTable.body[0].eligibleSamples)).toBe(2);
    for (const status of ['DOWN', 'PENDING', 'UNKNOWN', 'PAUSED']) {
      await db.query('UPDATE monitors SET status=?,enabled=? WHERE id=?', [
        status,
        status !== 'PAUSED',
        monitor.id,
      ]);
      const { body } = await summary();
      expect(body.statuses[status]).toBe(1);
      expect(body.down).toBe(status === 'DOWN' ? 1 : 0);
      expect(body.up + body.down + body.other).toBe(body.domains);
    }
    const [ssl] = await db.query(
      "SELECT id FROM monitors WHERE domain_id=? AND type='SSL'",
      [id],
    );
    const expiry = new Date(Date.now() + 6 * 86400000).toISOString();
    await db.query(
      `INSERT INTO check_runs (monitor_id,scheduled_at,checked_at,outcome,details)
      VALUES (?,UTC_TIMESTAMP(3),UTC_TIMESTAMP(3),'SUCCESS',JSON_OBJECT('expiresAt',?,'remainingDays',99))`,
      [ssl.id, expiry],
    );
    const updated = await summary();
    expect(updated.body.expiry[0]).toMatchObject({
      expires_at: expiry,
      remainingDays: 6,
    });

    const notification = app.get(NotificationWorker);
    sender.mockResolvedValueOnce({ status: 429, delay: 120 });
    await notification.processOne();
    const [retried] = await db.query(
      `SELECT status,TIMESTAMPDIFF(SECOND,UTC_TIMESTAMP(),next_attempt_at) AS delay
      FROM notification_outbox WHERE channel_id=? AND event_key LIKE '%:open'`,
      [channel.body.id],
    );
    expect(retried.status).toBe('PENDING');
    expect(Number(retried.delay)).toBeGreaterThanOrEqual(119);
    await notification.processOne();
    expect(sender).toHaveBeenCalledTimes(1);
    await db.query(
      `UPDATE notification_outbox SET next_attempt_at=UTC_TIMESTAMP(3)
      WHERE channel_id=? AND status='PENDING'`,
      [channel.body.id],
    );
    await notification.processOne();
    await notification.processOne();
    expect(sender).toHaveBeenCalledTimes(3);
    const deliveries = await http
      .get(api('/notification-channels/deliveries'))
      .set('Authorization', token)
      .expect(200);
    expect(deliveries.body.map((row) => row.status)).toEqual([
      'SENT',
      'SENT',
      'RETRY',
    ]);
    sender.mockRestore();
  });
});
