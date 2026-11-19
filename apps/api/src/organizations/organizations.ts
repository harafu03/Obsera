import {
  Body,
  Controller,
  Get,
  Injectable,
  NotFoundException,
  Param,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { IsString, Length } from 'class-validator';
import { DataSource, EntityManager } from 'typeorm';
import { AccessGuard, UserId } from '../auth/auth.controller';

export const plans = {
  FREE: {
    domains: 3,
    channels: 1,
    retentionDays: 7,
    intervals: { HTTP: 300, SSL: 43200, DNS: 600, DOMAIN_EXPIRY: 86400 },
  },
  PRO: {
    domains: 20,
    channels: 5,
    retentionDays: 90,
    intervals: { HTTP: 60, SSL: 43200, DNS: 600, DOMAIN_EXPIRY: 86400 },
  },
};

export function validId(id: string) {
  if (typeof id !== 'string' || !/^[1-9][0-9]{0,19}$/.test(id))
    throw new NotFoundException();
  return id;
}

@Injectable()
export class Organizations {
  constructor(private readonly db: DataSource) {}

  async list(user: string) {
    return this.db.query(
      `SELECT o.*,m.role FROM organizations o
      JOIN organization_members m ON m.organization_id=o.id WHERE m.user_id=? ORDER BY o.id`,
      [user],
    );
  }

  async scope(
    user: string,
    id?: string,
    write = false,
    tx: EntityManager = this.db.manager,
  ) {
    if (id !== undefined) validId(id);
    const [membership] = await tx.query(
      `SELECT o.id,o.name,o.plan,m.role FROM organizations o
      JOIN organization_members m ON m.organization_id=o.id
      WHERE m.user_id=? AND (? IS NULL OR o.id=?) ORDER BY o.id LIMIT 1`,
      [user, id ?? null, id ?? null],
    );
    if (!membership || (write && membership.role === 'VIEWER'))
      throw new NotFoundException();
    return membership as {
      id: string;
      name: string;
      plan: keyof typeof plans;
      role: string;
    };
  }

  async lock(user: string, id: string | undefined, tx: EntityManager) {
    const organization = await this.scope(user, id, true, tx);
    const [row] = await tx.query(
      'SELECT plan FROM organizations WHERE id=? FOR UPDATE',
      [organization.id],
    );
    return { ...organization, plan: row.plan as keyof typeof plans };
  }

  async usage(id: string, tx: EntityManager = this.db.manager) {
    const [row] = await tx.query(
      `SELECT
      (SELECT COUNT(*) FROM domains WHERE organization_id=?) AS domains,
      (SELECT COUNT(*) FROM notification_channels WHERE organization_id=?) AS channels`,
      [id, id],
    );
    return { domains: Number(row.domains), channels: Number(row.channels) };
  }

  async audit(
    tx: EntityManager,
    organization: string,
    user: string,
    action: string,
    details: object,
  ) {
    await tx.query(
      'INSERT INTO audit_logs (organization_id,user_id,action,details) VALUES (?,?,?,?)',
      [organization, user, action, JSON.stringify(details)],
    );
  }
}

class ProjectDto {
  @IsString()
  @Length(1, 120)
  name: string;
}

@Controller()
@UseGuards(AccessGuard)
export class OrganizationsController {
  constructor(
    private readonly organizations: Organizations,
    private readonly db: DataSource,
  ) {}

  @Get('organizations')
  list(@UserId() user: string) {
    return this.organizations.list(user);
  }

  @Get('organizations/:id')
  get(@UserId() user: string, @Param('id') id: string) {
    return this.organizations.scope(user, id);
  }

  @Get('projects')
  async projects(@UserId() user: string, @Query('organizationId') id?: string) {
    const organization = await this.organizations.scope(user, id);
    return this.db.query(
      'SELECT * FROM projects WHERE organization_id=? ORDER BY id',
      [organization.id],
    );
  }

  @Get('projects/:id')
  async project(@UserId() user: string, @Param('id') id: string) {
    const [project] = await this.db.query(
      `SELECT p.* FROM projects p JOIN organization_members m
      ON m.organization_id=p.organization_id WHERE p.id=? AND m.user_id=?`,
      [validId(id), user],
    );
    if (!project) throw new NotFoundException();
    return project;
  }

  @Post('projects')
  async createProject(
    @UserId() user: string,
    @Body() dto: ProjectDto,
    @Query('organizationId') id?: string,
  ) {
    return this.db.transaction(async (tx) => {
      const organization = await this.organizations.lock(user, id, tx);
      const result = await tx.query(
        'INSERT INTO projects (organization_id,name) VALUES (?,?)',
        [organization.id, dto.name],
      );
      await this.organizations.audit(
        tx,
        organization.id,
        user,
        'PROJECT_CREATED',
        { id: result.insertId },
      );
      return {
        id: String(result.insertId),
        organizationId: organization.id,
        name: dto.name,
      };
    });
  }

  @Get('plans/current')
  async current(@UserId() user: string, @Query('organizationId') id?: string) {
    const organization = await this.organizations.scope(user, id);
    return { plan: organization.plan, limits: plans[organization.plan] };
  }

  @Get('plans/usage')
  async usage(@UserId() user: string, @Query('organizationId') id?: string) {
    const organization = await this.organizations.scope(user, id);
    return {
      ...(await this.organizations.usage(organization.id)),
      limits: plans[organization.plan],
    };
  }
}
