import {
  BadRequestException,
  Controller,
  Get,
  NotFoundException,
  Param,
  Query,
  UseGuards,
} from '@nestjs/common';
import { DataSource } from 'typeorm';
import { AccessGuard, UserId } from '../auth/auth.controller';
import {
  certificateDays,
  httpMonitorJoin,
  serviceStatus,
} from '../domains/service-status';
import { buildTimeline } from './timeline';
import { Domains } from '../domains/domains';
import { Organizations, plans, validId } from '../organizations/organizations';

@Controller()
@UseGuards(AccessGuard)
export class DashboardController {
  constructor(
    private readonly db: DataSource,
    private readonly organizations: Organizations,
    private readonly domains: Domains,
  ) {}

  @Get('dashboard/summary')
  async summary(@UserId() user: string, @Query('organizationId') id?: string) {
    const org = await this.organizations.scope(user, id);
    const [states, [checks], [incidents], certificates] = await Promise.all([
      this.db.query(
        `SELECT ${serviceStatus} AS status, COUNT(*) AS total
        FROM domains d ${httpMonitorJoin} WHERE d.organization_id=? GROUP BY ${serviceStatus}`,
        [org.id],
      ),
      this.db.query(
        `SELECT AVG(CAST(c.duration_ms AS DECIMAL(20,8))) AS averageResponseMs
        FROM domains d JOIN monitors m ON m.domain_id=d.id AND m.type='HTTP'
        JOIN check_runs c ON c.monitor_id=m.id
        WHERE d.organization_id=? AND c.outcome='SUCCESS'
        AND c.checked_at>=DATE_SUB(UTC_TIMESTAMP(3),INTERVAL 24 HOUR)`,
        [org.id],
      ),
      this.db.query(
        `SELECT COUNT(*) AS incidents FROM incidents i JOIN monitors m ON m.id=i.monitor_id AND m.type='HTTP'
        JOIN domains d ON d.id=m.domain_id WHERE d.organization_id=? AND i.opened_at>=DATE_SUB(UTC_TIMESTAMP(3),INTERVAL 24 HOUR)`,
        [org.id],
      ),
      this.db.query(
        `SELECT d.id,d.hostname,c.details,c.checked_at,
        JSON_UNQUOTE(JSON_EXTRACT(c.details,'$.expiresAt')) AS expires_at
        FROM domains d LEFT JOIN monitors m ON m.domain_id=d.id AND m.type='SSL'
        LEFT JOIN check_runs c ON c.id=(SELECT id FROM check_runs WHERE monitor_id=m.id ORDER BY checked_at DESC,id DESC LIMIT 1)
        WHERE d.organization_id=? ORDER BY d.id`,
        [org.id],
      ),
    ]);
    const statuses = Object.fromEntries(
      [
        'UP',
        'DOWN',
        'DEGRADED',
        'RECOVERING',
        'PENDING',
        'UNKNOWN',
        'PAUSED',
      ].map((key) => [key, 0]),
    );
    for (const state of states) statuses[state.status] = Number(state.total);
    const domains = Object.values(statuses).reduce(
      (total, count) => total + count,
      0,
    );
    const certificateRows = certificates.map((row) => ({
      ...row,
      remainingDays: certificateDays(row.expires_at),
    }));
    return {
      domains,
      up: statuses.UP,
      down: statuses.DOWN,
      other: domains - statuses.UP - statuses.DOWN,
      statuses,
      ...checks,
      incidents: Number(incidents.incidents),
      expiry: certificateRows
        .filter((row) => row.remainingDays !== null && row.remainingDays <= 30)
        .sort((first, second) => first.remainingDays - second.remainingDays),
      sslUnknown: certificateRows.filter((row) => row.remainingDays === null),
      updatedAt: new Date(),
    };
  }

  @Get('dashboard/http-history')
  async history(
    @UserId() user: string,
    @Query('domainId') domainId: string,
    @Query('period') period = '24h',
  ) {
    const periods = { '1h': 1, '24h': 24, '7d': 168 };
    if (!Object.prototype.hasOwnProperty.call(periods, period))
      throw new BadRequestException('Invalid period');
    const domain = await this.domains.get(user, validId(domainId));
    const [monitor] = await this.db.query(
      "SELECT id,interval_seconds,status,enabled FROM monitors WHERE domain_id=? AND type='HTTP'",
      [domain.id],
    );
    const end = new Date();
    const start = new Date(+end - periods[period] * 3600000);
    const timelineStart = new Date(+end - 86400000);
    const gapMs = monitor ? monitor.interval_seconds * 2000 : 0;
    const evidenceStart = new Date(Math.min(+start, +timelineStart - gapMs));
    const [samples, events, anchor] = monitor
      ? await Promise.all([
          this.db.query(
            `SELECT checked_at,duration_ms,outcome FROM check_runs WHERE monitor_id=? AND checked_at>=?
        AND checked_at<=? ORDER BY checked_at,id`,
            [monitor.id, evidenceStart, end],
          ),
          this.db.query(
            `SELECT e.created_at,e.details,e.incident_id,i.cause FROM incident_events e
        LEFT JOIN incidents i ON i.id=e.incident_id WHERE e.monitor_id=? AND e.kind='STATUS_CHANGED'
        AND e.created_at>=? AND e.created_at<=? ORDER BY e.created_at,e.id`,
            [monitor.id, timelineStart, end],
          ),
          this.db.query(
            `SELECT e.created_at,e.details,e.incident_id,i.cause FROM incident_events e
        LEFT JOIN incidents i ON i.id=e.incident_id WHERE e.monitor_id=? AND e.kind='STATUS_CHANGED'
        AND e.created_at<? ORDER BY e.created_at DESC,e.id DESC LIMIT 1`,
            [monitor.id, timelineStart],
          ),
        ])
      : [[], [], []];
    const points = samples
      .filter((sample) => sample.checked_at >= start)
      .map((sample) => ({
        checked_at: sample.checked_at,
        outcome: sample.outcome,
        duration_ms: sample.outcome === 'SUCCESS' ? sample.duration_ms : null,
      }));
    const successful = points.filter((point) => point.duration_ms !== null);
    let successes = 0;
    let eligibleSamples = 0;
    for (const sample of samples) {
      if (sample.checked_at < timelineStart) continue;
      if (sample.outcome === 'SUCCESS') successes++;
      if (sample.outcome === 'SUCCESS' || sample.outcome === 'FAILURE')
        eligibleSamples++;
    }
    const initialStatus =
      events[0]?.details.from ??
      (monitor?.enabled === 0 ? 'PAUSED' : monitor?.status);
    return {
      start,
      end,
      timelineStart,
      gapMs,
      uptime: eligibleSamples ? (100 * successes) / eligibleSamples : null,
      successes,
      eligibleSamples,
      points,
      averageMs: successful.length
        ? successful.reduce((sum, point) => sum + point.duration_ms, 0) /
          successful.length
        : null,
      timeline: buildTimeline(
        +timelineStart,
        +end,
        gapMs,
        samples,
        [...anchor, ...events],
        initialStatus,
      ),
    };
  }

  @Get('dashboard/activity')
  async activity(@UserId() user: string, @Query('organizationId') id?: string) {
    const org = await this.organizations.scope(user, id);
    return this.db.query(
      `SELECT e.id,e.kind,e.details,e.created_at,d.hostname,d.id AS domain_id,m.type
      FROM incident_events e JOIN monitors m ON m.id=e.monitor_id JOIN domains d ON d.id=m.domain_id
      WHERE d.organization_id=? AND e.created_at>=DATE_SUB(UTC_TIMESTAMP(),INTERVAL ? DAY)
      ORDER BY e.id DESC LIMIT 30`,
      [org.id, plans[org.plan].retentionDays],
    );
  }

  @Get('domains/:id/metrics')
  async metrics(@UserId() user: string, @Param('id') id: string) {
    const domain = await this.domains.get(user, id);
    const org = await this.organizations.scope(user, domain.organization_id);
    const [summary] = await this.db.query(
      `SELECT COUNT(*) AS samples,
      COUNT(CASE WHEN c.outcome='SUCCESS' THEN 1 END) AS successes,
      COUNT(CASE WHEN c.outcome='UNKNOWN' THEN 1 END) AS unknowns,
      COUNT(CASE WHEN c.outcome IN ('SUCCESS','FAILURE') THEN 1 END) AS eligibleSamples,
      AVG(CASE WHEN c.outcome='SUCCESS' THEN CAST(c.duration_ms AS DECIMAL(20,8)) END) AS averageMs,
      MIN(CASE WHEN c.outcome='SUCCESS' THEN c.duration_ms END) AS minimumMs,
      MAX(CASE WHEN c.outcome='SUCCESS' THEN c.duration_ms END) AS maximumMs
      FROM check_runs c JOIN monitors m ON m.id=c.monitor_id WHERE m.domain_id=? AND m.type='HTTP'
      AND c.checked_at>=DATE_SUB(UTC_TIMESTAMP(3),INTERVAL ? DAY)`,
      [id, plans[org.plan].retentionDays],
    );
    const eligible = Number(summary.eligibleSamples);
    return {
      ...summary,
      windowDays: plans[org.plan].retentionDays,
      uptime: eligible ? (100 * Number(summary.successes)) / eligible : null,
    };
  }

  @Get('domains/:id/uptime')
  async uptime(@UserId() user: string, @Param('id') id: string) {
    const { uptime, samples, successes, unknowns } = await this.metrics(
      user,
      id,
    );
    return { uptime, samples, successes, unknowns };
  }

  @Get('domains/:id/response-times')
  async times(@UserId() user: string, @Param('id') id: string) {
    const domain = await this.domains.get(user, id);
    const org = await this.organizations.scope(user, domain.organization_id);
    const rows = await this.db.query(
      `SELECT c.checked_at,c.duration_ms,c.outcome FROM check_runs c JOIN monitors m ON m.id=c.monitor_id
      WHERE m.domain_id=? AND m.type='HTTP' AND c.checked_at>=DATE_SUB(UTC_TIMESTAMP(),INTERVAL ? DAY)
      ORDER BY c.checked_at DESC,c.id DESC LIMIT 1000`,
      [id, plans[org.plan].retentionDays],
    );
    return rows.reverse();
  }

  @Get('domains/:id/checks')
  async latest(@UserId() user: string, @Param('id') id: string) {
    const domain = await this.domains.get(user, id);
    const org = await this.organizations.scope(user, domain.organization_id);
    return this.db.query(
      `SELECT m.type,m.status,c.checked_at,c.outcome,c.duration_ms,c.details FROM monitors m
      LEFT JOIN check_runs c ON c.id=(SELECT id FROM check_runs WHERE monitor_id=m.id
        AND checked_at>=DATE_SUB(UTC_TIMESTAMP(),INTERVAL ? DAY) ORDER BY checked_at DESC,id DESC LIMIT 1)
      WHERE m.domain_id=? ORDER BY m.id`,
      [plans[org.plan].retentionDays, id],
    );
  }

  @Get('domains/:id/dns-changes')
  async dnsChanges(@UserId() user: string, @Param('id') id: string) {
    const domain = await this.domains.get(user, id);
    const org = await this.organizations.scope(user, domain.organization_id);
    return this.db.query(
      `SELECT e.id,e.details,e.created_at FROM incident_events e
      JOIN monitors m ON m.id=e.monitor_id WHERE m.domain_id=? AND e.kind='DNS_CHANGED'
      AND e.created_at>=DATE_SUB(UTC_TIMESTAMP(),INTERVAL ? DAY) ORDER BY e.id DESC LIMIT 100`,
      [id, plans[org.plan].retentionDays],
    );
  }

  @Get('incidents')
  async incidents(
    @UserId() user: string,
    @Query('organizationId') id?: string,
    @Query('domainId') domain?: string,
  ) {
    const org = await this.organizations.scope(user, id);
    if (domain) validId(domain);
    return this.db.query(
      `SELECT i.id,i.opened_at,i.resolved_at,i.cause,m.type,d.hostname,d.id AS domain_id,
      TIMESTAMPDIFF(SECOND,i.opened_at,COALESCE(i.resolved_at,UTC_TIMESTAMP())) AS duration_seconds
      FROM incidents i JOIN monitors m ON m.id=i.monitor_id JOIN domains d ON d.id=m.domain_id
      WHERE d.organization_id=? AND (? IS NULL OR d.id=?) AND
        (i.resolved_at IS NULL OR i.resolved_at>=DATE_SUB(UTC_TIMESTAMP(),INTERVAL ? DAY))
      ORDER BY i.opened_at DESC LIMIT 100`,
      [org.id, domain ?? null, domain ?? null, plans[org.plan].retentionDays],
    );
  }

  @Get('incidents/:id')
  async incident(@UserId() user: string, @Param('id') id: string) {
    const [incident] = await this.db.query(
      `SELECT i.id,i.opened_at,i.resolved_at,i.cause,m.type,d.hostname,
      TIMESTAMPDIFF(SECOND,i.opened_at,COALESCE(i.resolved_at,UTC_TIMESTAMP())) AS duration_seconds
      FROM incidents i JOIN monitors m ON m.id=i.monitor_id JOIN domains d ON d.id=m.domain_id
      JOIN organizations o ON o.id=d.organization_id JOIN organization_members r ON r.organization_id=o.id
      WHERE i.id=? AND r.user_id=? AND (i.resolved_at IS NULL OR
        i.resolved_at>=DATE_SUB(UTC_TIMESTAMP(),INTERVAL IF(o.plan='PRO',?,?) DAY))`,
      [validId(id), user, plans.PRO.retentionDays, plans.FREE.retentionDays],
    );
    if (!incident) throw new NotFoundException();
    const events = await this.db.query(
      'SELECT id,kind,details,created_at FROM incident_events WHERE incident_id=? ORDER BY id',
      [id],
    );
    return { ...incident, events };
  }
}
