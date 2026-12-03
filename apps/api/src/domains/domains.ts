import {
  Body,
  ConflictException,
  Controller,
  Delete,
  Get,
  HttpCode,
  Injectable,
  NotFoundException,
  Param,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { IsOptional, IsString, Length, Matches } from 'class-validator';
import { DataSource, EntityManager, QueryFailedError } from 'typeorm';
import { AccessGuard, UserId } from '../auth/auth.controller';
import { Organizations, plans, validId } from '../organizations/organizations';
import {
  certificateDays,
  httpMonitorJoin,
  serviceStatus,
} from './service-status';
import { normalizeDomain } from './normalize';

class CreateDomain {
  @IsString()
  @Length(1, 2048)
  domain: string;

  @IsOptional()
  @IsString()
  @Matches(/^[1-9][0-9]{0,19}$/)
  projectId?: string;
}

class UpdateDomain {
  @IsString()
  @Length(0, 120)
  label: string;
}

@Injectable()
export class Domains {
  constructor(
    private readonly db: DataSource,
    private readonly organizations: Organizations,
  ) {}

  async get(
    user: string,
    id: string,
    write = false,
    tx: EntityManager = this.db.manager,
  ) {
    const [domain] = await tx.query(
      `SELECT d.* FROM domains d JOIN organization_members m
      ON m.organization_id=d.organization_id WHERE d.id=? AND m.user_id=? AND (?=0 OR m.role!='VIEWER')`,
      [validId(id), user, +write],
    );
    if (!domain) throw new NotFoundException();
    return domain;
  }

  async create(user: string, orgId: string | undefined, body: CreateDomain) {
    const { hostname, scheme } = normalizeDomain(body.domain);
    try {
      return await this.db.transaction('READ COMMITTED', async (tx) => {
        const organization = await this.organizations.lock(user, orgId, tx);
        const [existing] = await tx.query(
          'SELECT id FROM domains WHERE organization_id=? AND hostname=?',
          [organization.id, hostname],
        );
        if (existing) throw this.duplicate();
        const policy = plans[organization.plan];
        const usage = await this.organizations.usage(organization.id, tx);
        if (usage.domains >= policy.domains) {
          throw new ConflictException({
            code: 'DOMAIN_LIMIT_EXCEEDED',
            message: '등록 가능한 도메인 수를 초과했습니다.',
            limit: policy.domains,
            current: usage.domains,
          });
        }
        const [project] = await tx.query(
          'SELECT id FROM projects WHERE organization_id=? AND (? IS NULL OR id=?) ORDER BY id LIMIT 1',
          [organization.id, body.projectId ?? null, body.projectId ?? null],
        );
        if (!project) throw new NotFoundException();
        const result = await tx.query(
          'INSERT INTO domains (organization_id,project_id,hostname,scheme) VALUES (?,?,?,?)',
          [organization.id, project.id, hostname, scheme],
        );
        for (const [type, interval] of Object.entries(policy.intervals)) {
          await tx.query(
            'INSERT INTO monitors (domain_id,type,interval_seconds,next_check_at) VALUES (?,?,?,UTC_TIMESTAMP(3))',
            [result.insertId, type, interval],
          );
        }
        await this.organizations.audit(
          tx,
          organization.id,
          user,
          'DOMAIN_CREATED',
          { hostname },
        );
        return {
          id: String(result.insertId),
          hostname,
          scheme,
          status: 'PENDING',
        };
      });
    } catch (error) {
      if (
        (error instanceof QueryFailedError &&
          (error.driverError as NodeJS.ErrnoException).code) === 'ER_DUP_ENTRY'
      )
        throw this.duplicate();
      throw error;
    }
  }

  private duplicate() {
    return new ConflictException({
      code: 'DOMAIN_EXISTS',
      message: '이미 등록된 도메인입니다.',
    });
  }
}

@Controller('domains')
@UseGuards(AccessGuard)
export class DomainsController {
  constructor(
    private readonly db: DataSource,
    private readonly domains: Domains,
    private readonly organizations: Organizations,
  ) {}

  @Get()
  async list(
    @UserId() user: string,
    @Query('organizationId') org?: string,
    @Query('window') window?: string,
    @Query('after') after?: string,
  ) {
    const organization = await this.organizations.scope(user, org);
    const days = window === '24h' ? 1 : plans[organization.plan].retentionDays;
    return this.db
      .query(
        `SELECT d.*, ${serviceStatus} AS status, m.last_checked_at,
        (SELECT 100*AVG(c.outcome='SUCCESS') FROM check_runs c WHERE c.monitor_id=m.id AND c.outcome IN ('SUCCESS','FAILURE')
          AND c.checked_at>=DATE_SUB(UTC_TIMESTAMP(3),INTERVAL ? DAY)) AS uptime,
        (SELECT COUNT(*) FROM check_runs c WHERE c.monitor_id=m.id AND c.outcome='SUCCESS'
          AND c.checked_at>=DATE_SUB(UTC_TIMESTAMP(3),INTERVAL ? DAY)) AS successes,
        (SELECT COUNT(*) FROM check_runs c WHERE c.monitor_id=m.id AND c.outcome IN ('SUCCESS','FAILURE')
          AND c.checked_at>=DATE_SUB(UTC_TIMESTAMP(3),INTERVAL ? DAY)) AS eligibleSamples,
        (SELECT AVG(CAST(c.duration_ms AS DECIMAL(20,8))) FROM check_runs c WHERE c.monitor_id=m.id AND c.outcome='SUCCESS'
          AND c.checked_at>=DATE_SUB(UTC_TIMESTAMP(3),INTERVAL ? DAY)) AS average_ms,
        JSON_UNQUOTE(JSON_EXTRACT(cert.details,'$.expiresAt')) AS ssl_expires_at,
        COALESCE(tls_monitor.status,'UNKNOWN') AS ssl_status,
        COALESCE(dns_monitor.status,'UNKNOWN') AS dns_status,
        COALESCE(rdap_monitor.status,'UNKNOWN') AS rdap_status
      FROM domains d ${httpMonitorJoin}
      LEFT JOIN monitors tls_monitor ON tls_monitor.domain_id=d.id AND tls_monitor.type='SSL'
      LEFT JOIN monitors dns_monitor ON dns_monitor.domain_id=d.id AND dns_monitor.type='DNS'
      LEFT JOIN monitors rdap_monitor ON rdap_monitor.domain_id=d.id AND rdap_monitor.type='DOMAIN_EXPIRY'
      LEFT JOIN check_runs cert ON cert.id=(SELECT id FROM check_runs WHERE monitor_id=tls_monitor.id ORDER BY checked_at DESC,id DESC LIMIT 1)
      WHERE d.organization_id=? AND d.id>? ORDER BY d.id LIMIT 50`,
        [
          days,
          days,
          days,
          days,
          organization.id,
          after === undefined ? '0' : validId(after),
        ],
      )
      .then((rows) =>
        rows.map((row) => ({
          ...row,
          windowDays: days,
          ssl_days: certificateDays(row.ssl_expires_at),
        })),
      );
  }

  @Post()
  create(
    @UserId() user: string,
    @Query('organizationId') org: string,
    @Body() body: CreateDomain,
  ) {
    return this.domains.create(user, org, body);
  }

  @Get(':id')
  get(@UserId() user: string, @Param('id') id: string) {
    return this.domains.get(user, id);
  }

  @Get(':id/monitors')
  async monitors(@UserId() user: string, @Param('id') id: string) {
    await this.domains.get(user, id);
    return this.db.query(
      'SELECT * FROM monitors WHERE domain_id=? ORDER BY id',
      [id],
    );
  }

  @Patch(':id')
  async update(
    @UserId() user: string,
    @Param('id') id: string,
    @Body() body: UpdateDomain,
  ) {
    return this.db.transaction(async (tx) => {
      const domain = await this.domains.get(user, id, true, tx);
      await tx.query('UPDATE domains SET label=? WHERE id=?', [
        body.label || null,
        id,
      ]);
      await this.organizations.audit(
        tx,
        domain.organization_id,
        user,
        'DOMAIN_UPDATED',
        { id },
      );
      return { ...domain, label: body.label || null };
    });
  }

  @Delete(':id')
  @HttpCode(204)
  async remove(@UserId() user: string, @Param('id') id: string) {
    await this.db.transaction(async (tx) => {
      const domain = await this.domains.get(user, id, true, tx);
      await this.organizations.lock(user, domain.organization_id, tx);
      await tx.query('DELETE FROM domains WHERE id=?', [id]);
      await this.organizations.audit(
        tx,
        domain.organization_id,
        user,
        'DOMAIN_DELETED',
        { id },
      );
    });
  }
}
