import {
  BadRequestException,
  Body,
  Controller,
  Get,
  NotFoundException,
  Param,
  Patch,
  Post,
  UseGuards,
} from '@nestjs/common';
import {
  ArrayMaxSize,
  ArrayUnique,
  IsArray,
  IsInt,
  Max,
  Min,
} from 'class-validator';
import { DataSource, EntityManager } from 'typeorm';
import { AccessGuard, UserId } from '../auth/auth.controller';
import { Organizations, validId } from '../organizations/organizations';

class MonitorSettings {
  @IsArray()
  @ArrayMaxSize(100)
  @ArrayUnique()
  @IsInt({ each: true })
  @Min(100, { each: true })
  @Max(599, { each: true })
  allowedStatuses: number[];
}

@Controller('monitors')
@UseGuards(AccessGuard)
export class MonitorsController {
  constructor(
    private readonly db: DataSource,
    private readonly organizations: Organizations,
  ) {}

  @Get(':id')
  get(@UserId() user: string, @Param('id') id: string) {
    return this.find(this.db.manager, user, id, false);
  }

  @Patch(':id')
  patch(
    @UserId() user: string,
    @Param('id') id: string,
    @Body() settings: MonitorSettings,
  ) {
    return this.db.transaction(async (tx) => {
      const monitor = await this.find(tx, user, id, true);
      if (monitor.type !== 'HTTP')
        throw new BadRequestException(
          'HTTP 상태 코드 설정은 HTTP 검사에만 적용됩니다.',
        );
      await tx.query('UPDATE monitors SET settings=? WHERE id=?', [
        JSON.stringify(settings),
        id,
      ]);
      await this.organizations.audit(
        tx,
        monitor.organization_id,
        user,
        'MONITOR_CONFIGURED',
        { id },
      );
      return { ...monitor, settings };
    });
  }

  @Post(':id/pause')
  pause(@UserId() user: string, @Param('id') id: string) {
    return this.toggle(user, id, false);
  }

  @Post(':id/resume')
  resume(@UserId() user: string, @Param('id') id: string) {
    return this.toggle(user, id, true);
  }

  private toggle(user: string, id: string, enabled: boolean) {
    return this.db.transaction(async (tx) => {
      const monitor = await this.find(tx, user, id, true);
      if (!!monitor.enabled === enabled) return monitor;
      const status = enabled ? 'PENDING' : 'PAUSED';
      await tx.query(
        `UPDATE monitors SET enabled=?,status=?,consecutive_failures=0,
        consecutive_successes=0,next_check_at=UTC_TIMESTAMP(3) WHERE id=?`,
        [enabled, status, id],
      );
      await tx.query('DELETE FROM monitor_leases WHERE monitor_id=?', [id]);
      await tx.query(
        'INSERT INTO incident_events (monitor_id,kind,details) VALUES (?,?,?)',
        [
          id,
          'STATUS_CHANGED',
          JSON.stringify({ from: monitor.status, to: status }),
        ],
      );
      await this.organizations.audit(
        tx,
        monitor.organization_id,
        user,
        enabled ? 'MONITOR_RESUMED' : 'MONITOR_PAUSED',
        { id },
      );
      return { ...monitor, enabled, status };
    });
  }

  private async find(
    tx: EntityManager,
    user: string,
    id: string,
    write: boolean,
  ) {
    const [monitor] = await tx.query(
      `SELECT m.*,d.organization_id FROM monitors m
      JOIN domains d ON d.id=m.domain_id JOIN organization_members r ON r.organization_id=d.organization_id
      WHERE m.id=? AND r.user_id=? AND (?=0 OR r.role!='VIEWER') ${write ? 'FOR UPDATE OF m' : ''}`,
      [validId(id), user, +write],
    );
    if (!monitor) throw new NotFoundException();
    return monitor;
  }
}
