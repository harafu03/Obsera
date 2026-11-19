import {
  Controller,
  Get,
  NotFoundException,
  Param,
  Query,
  UseGuards,
} from '@nestjs/common';
import { DataSource } from 'typeorm';
import { AccessGuard, UserId } from '../auth/auth.controller';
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
    const retention = plans[org.plan].retentionDays;
    const [counts] = await this.db.query(
      `SELECT COUNT(*) AS domains,
      COUNT(CASE WHEN NOT EXISTS(SELECT 1 FROM monitors m WHERE m.domain_id=d.id AND m.status!='UP') THEN 1 END) AS up,
      COUNT(CASE WHEN EXISTS(SELECT 1 FROM monitors m WHERE m.domain_id=d.id AND m.status='DOWN') THEN 1 END) AS down
      FROM domains d WHERE d.organization_id=?`,
      [org.id],
    );
    const [checks] = await this.db.query(
      `SELECT AVG(c.duration_ms) AS averageResponseMs
      FROM check_runs c JOIN monitors m ON m.id=c.monitor_id JOIN domains d ON d.id=m.domain_id
      WHERE d.organization_id=? AND m.type='HTTP' AND c.outcome='SUCCESS'
      AND c.checked_at>=DATE_SUB(UTC_TIMESTAMP(),INTERVAL ? DAY)`,
      [org.id, retention],
    );
    const [incidents] = await this.db.query(
      `SELECT COUNT(*) AS incidents FROM incidents i JOIN monitors m ON m.id=i.monitor_id
      JOIN domains d ON d.id=m.domain_id WHERE d.organization_id=? AND i.opened_at>=DATE_SUB(UTC_TIMESTAMP(),INTERVAL ? DAY)`,
      [org.id, retention],
    );
    const expiry = await this.db.query(
      `SELECT d.id,d.hostname,c.details,c.checked_at FROM domains d
      JOIN monitors m ON m.domain_id=d.id AND m.type='SSL'
      JOIN check_runs c ON c.id=(SELECT id FROM check_runs WHERE monitor_id=m.id ORDER BY checked_at DESC,id DESC LIMIT 1)
      WHERE d.organization_id=? AND JSON_EXTRACT(c.details,'$.remainingDays') BETWEEN 0 AND 30`,
      [org.id],
    );
    return { ...counts, ...checks, ...incidents, expiry };
  }

  @Get('dashboard/activity')
  async activity(@UserId() user: string, @Query('organizationId') id?: string) {
    const org = await this.organizations.scope(user, id);
    return this.db.query(
      `SELECT e.id,e.kind,e.details,e.created_at,d.hostname,m.type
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
      AVG(CASE WHEN c.outcome='SUCCESS' THEN c.duration_ms END) AS averageMs,
      MIN(CASE WHEN c.outcome='SUCCESS' THEN c.duration_ms END) AS minimumMs,
      MAX(CASE WHEN c.outcome='SUCCESS' THEN c.duration_ms END) AS maximumMs
      FROM check_runs c JOIN monitors m ON m.id=c.monitor_id WHERE m.domain_id=? AND m.type='HTTP'
      AND c.checked_at>=DATE_SUB(UTC_TIMESTAMP(),INTERVAL ? DAY)`,
      [id, plans[org.plan].retentionDays],
    );
    const eligible = Number(summary.samples) - Number(summary.unknowns);
    return {
      ...summary,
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
