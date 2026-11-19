import { Injectable, Logger } from '@nestjs/common';
import { Interval } from '@nestjs/schedule';
import { randomUUID } from 'node:crypto';
import { DataSource, EntityManager } from 'typeorm';
import { Check, Checkers, Target } from './checkers';
import { Realtime } from '../realtime/realtime';
import { nextState } from './state';

interface Job extends Target {
  id: string;
  organization_id: string;
  next_check_at: Date;
  token: string;
}

@Injectable()
export class CheckWorker {
  private running = false;
  private readonly logger = new Logger(CheckWorker.name);

  constructor(
    private readonly db: DataSource,
    private readonly checkers: Checkers,
    private readonly realtime: Realtime,
  ) {}

  @Interval(2500)
  async tick() {
    if (this.running || process.env.WORKERS_DISABLED === 'true') return;
    this.running = true;
    try {
      await Promise.allSettled(
        Array.from({ length: 4 }, () =>
          this.processOne().catch(() => {
            this.logger.error('Check worker execution failed');
          }),
        ),
      );
    } finally {
      this.running = false;
    }
  }

  async processOne() {
    const job = await this.claim();
    if (job) await this.complete(job, await this.checkers.run(job));
  }

  private claim(): Promise<Job | undefined> {
    return this.db.transaction('READ COMMITTED', async (tx) => {
      const [job] =
        await tx.query(`SELECT m.id,m.type,m.timeout_ms,m.settings,m.next_check_at,d.hostname,d.scheme,d.organization_id
        FROM monitors m JOIN domains d ON d.id=m.domain_id
        WHERE m.enabled=1 AND m.next_check_at<=UTC_TIMESTAMP(3) AND NOT EXISTS (
          SELECT 1 FROM monitor_leases l WHERE l.monitor_id=m.id AND l.expires_at>UTC_TIMESTAMP(3)
        ) ORDER BY m.next_check_at,m.id LIMIT 1 FOR UPDATE OF m SKIP LOCKED`);
      if (!job) return;
      const token = randomUUID();
      await tx.query(
        `INSERT INTO monitor_leases (monitor_id,token,expires_at)
        VALUES (?,?,DATE_ADD(UTC_TIMESTAMP(3),INTERVAL 60 SECOND))
        ON DUPLICATE KEY UPDATE token=?,expires_at=DATE_ADD(UTC_TIMESTAMP(3),INTERVAL 60 SECOND)`,
        [job.id, token, token],
      );
      return { ...job, token };
    });
  }

  private async complete(job: Job, check: Check) {
    const event = await this.db.transaction('READ COMMITTED', async (tx) => {
      const [monitor] = await tx.query(
        'SELECT * FROM monitors WHERE id=? FOR UPDATE',
        [job.id],
      );
      if (!monitor) return;
      const [lease] = await tx.query(
        'SELECT token FROM monitor_leases WHERE monitor_id=? AND expires_at>UTC_TIMESTAMP(3) FOR UPDATE',
        [job.id],
      );
      if (lease?.token !== job.token) return;
      if (!monitor.enabled || +monitor.next_check_at !== +job.next_check_at) {
        await tx.query('DELETE FROM monitor_leases WHERE monitor_id=?', [
          job.id,
        ]);
        return;
      }
      const [incident] = await tx.query(
        'SELECT id,opened_at FROM incidents WHERE monitor_id=? AND is_open=1',
        [job.id],
      );
      const state = nextState(
        check.outcome,
        monitor.consecutive_failures,
        monitor.consecutive_successes,
        !!incident,
        monitor.status,
      );
      const checkedAt = new Date();
      await tx.query(
        `INSERT INTO check_runs (monitor_id,scheduled_at,checked_at,outcome,duration_ms,details)
        VALUES (?,?,?,?,?,?)`,
        [
          job.id,
          job.next_check_at,
          checkedAt,
          check.outcome,
          check.duration,
          JSON.stringify(check.details),
        ],
      );
      if (job.type === 'DNS' && check.outcome === 'SUCCESS') {
        const [previous] = await tx.query(
          `SELECT details FROM check_runs WHERE monitor_id=? AND scheduled_at<>?
          AND outcome='SUCCESS' ORDER BY checked_at DESC,id DESC LIMIT 1`,
          [job.id, job.next_check_at],
        );
        if (
          previous?.details.records &&
          Object.keys(check.details.records).some(
            (type) =>
              JSON.stringify(previous.details.records[type]) !==
              JSON.stringify(check.details.records[type]),
          )
        ) {
          await tx.query(
            "INSERT INTO incident_events (monitor_id,kind,details) VALUES (?,'DNS_CHANGED',?)",
            [
              job.id,
              JSON.stringify({
                before: previous.details.records,
                after: check.details.records,
              }),
            ],
          );
        }
      }
      if (job.type === 'HTTP') await this.rollup(tx, job.id, checkedAt, check);
      let incidentId = incident?.id;
      if (state.status === 'DOWN' && !incident) {
        const cause = String(
          check.details.code ??
            (check.details.status
              ? `HTTP ${check.details.status}`
              : check.outcome),
        ).slice(0, 255);
        const row = await tx.query(
          'INSERT INTO incidents (monitor_id,opened_at,cause) VALUES (?,?,?)',
          [job.id, checkedAt, cause],
        );
        incidentId = row.insertId;
        await this.enqueue(
          tx,
          job,
          `incident:${incidentId}:open`,
          `🚨 Obsera 장애 발생\n도메인: ${job.hostname}\n검사: ${job.type}\n오류: ${cause}\n연속 실패: ${state.failures}\n발생 시각: ${checkedAt.toISOString()}`,
        );
      } else if (state.status === 'UP' && incident) {
        await tx.query('UPDATE incidents SET resolved_at=? WHERE id=?', [
          checkedAt,
          incidentId,
        ]);
        await this.enqueue(
          tx,
          job,
          `incident:${incidentId}:resolved`,
          `✅ Obsera 서비스 복구\n도메인: ${job.hostname}\n검사: ${job.type}\n장애 지속시간: ${Math.floor((+checkedAt - +incident.opened_at) / 60000)}분\n복구 시각: ${checkedAt.toISOString()}`,
        );
      }
      if (state.status !== monitor.status) {
        await tx.query(
          'INSERT INTO incident_events (monitor_id,incident_id,kind,details) VALUES (?,?,?,?)',
          [
            job.id,
            incidentId ?? null,
            'STATUS_CHANGED',
            JSON.stringify({ from: monitor.status, to: state.status }),
          ],
        );
      }
      if (
        (job.type === 'SSL' || job.type === 'DOMAIN_EXPIRY') &&
        typeof check.details.expiresAt === 'string'
      ) {
        const remaining = check.details.remainingDays;
        if (typeof remaining === 'number' && remaining >= 0) {
          const threshold = [1, 7, 30].find((days) => remaining <= days);
          if (threshold !== undefined) {
            const expiration = new Date(check.details.expiresAt).toISOString();
            await this.enqueue(
              tx,
              job,
              `expiry:${job.id}:${expiration}:${threshold}`,
              `⚠️ Obsera 만료 예정\n도메인: ${job.hostname}\n검사: ${job.type}\n만료 시각: ${expiration}`,
            );
          }
        }
      }
      await tx.query(
        `UPDATE monitors SET status=?,consecutive_failures=?,consecutive_successes=?,last_checked_at=?,
        next_check_at=DATE_ADD(?,INTERVAL interval_seconds SECOND) WHERE id=?`,
        [
          state.status,
          state.failures,
          state.successes,
          checkedAt,
          checkedAt,
          job.id,
        ],
      );
      await tx.query('DELETE FROM monitor_leases WHERE monitor_id=?', [job.id]);
      return {
        monitorId: job.id,
        status: state.status,
        previous: monitor.status,
        checkedAt,
        incidentCreated: state.status === 'DOWN' && !incident,
        incidentResolved: state.status === 'UP' && !!incident,
        incidentId: incidentId == null ? null : String(incidentId),
      };
    });
    if (!event) return;
    this.realtime.emit(job.organization_id, 'monitor.check.completed', {
      monitorId: job.id,
    });
    if (event.status !== event.previous)
      this.realtime.emit(job.organization_id, 'monitor.status.changed', event);
    if (event.incidentCreated)
      this.realtime.emit(job.organization_id, 'incident.created', event);
    if (event.incidentResolved)
      this.realtime.emit(job.organization_id, 'incident.resolved', event);
  }

  private async rollup(
    tx: EntityManager,
    monitorId: string,
    checkedAt: Date,
    check: Check,
  ) {
    const bucket = new Date(Math.floor(+checkedAt / 3600000) * 3600000);
    const success = Number(check.outcome === 'SUCCESS');
    const latency = success ? check.duration : null;
    await tx.query(
      `INSERT INTO metric_rollups
      (monitor_id,bucket_at,samples,successes,unknowns,latency_samples,latency_total,latency_min,latency_max)
      VALUES (?,?,1,?,?,?,?,?,?) AS sample ON DUPLICATE KEY UPDATE
      samples=metric_rollups.samples+1,successes=metric_rollups.successes+sample.successes,
      unknowns=metric_rollups.unknowns+sample.unknowns,latency_samples=metric_rollups.latency_samples+sample.latency_samples,
      latency_total=metric_rollups.latency_total+sample.latency_total,
      latency_min=COALESCE(LEAST(metric_rollups.latency_min,sample.latency_min),metric_rollups.latency_min,sample.latency_min),
      latency_max=COALESCE(GREATEST(metric_rollups.latency_max,sample.latency_max),metric_rollups.latency_max,sample.latency_max)`,
      [
        monitorId,
        bucket,
        success,
        Number(check.outcome === 'UNKNOWN'),
        success,
        latency ?? 0,
        latency,
        latency,
      ],
    );
  }

  private async enqueue(
    tx: EntityManager,
    job: Job,
    key: string,
    content: string,
  ) {
    await tx.query(
      `INSERT INTO notification_outbox (channel_id,event_key,payload,next_attempt_at)
      SELECT c.id,?,JSON_OBJECT('content',?),UTC_TIMESTAMP(3) FROM notification_channels c
      WHERE c.organization_id=? AND c.enabled=1 ON DUPLICATE KEY UPDATE event_key=notification_outbox.event_key`,
      [key, content, job.organization_id],
    );
  }
}
