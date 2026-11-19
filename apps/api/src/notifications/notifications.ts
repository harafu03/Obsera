import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Delete,
  Get,
  HttpCode,
  Injectable,
  Logger,
  NotFoundException,
  Param,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { Interval } from '@nestjs/schedule';
import { IsBoolean, IsOptional, IsString, Length } from 'class-validator';
import {
  createCipheriv,
  createDecipheriv,
  randomBytes,
  randomUUID,
} from 'node:crypto';
import { DataSource, EntityManager } from 'typeorm';
import { Realtime } from '../realtime/realtime';
import { AccessGuard, UserId } from '../auth/auth.controller';
import { Organizations, plans, validId } from '../organizations/organizations';

class ChannelInput {
  @IsString()
  @Length(1, 120)
  name: string;

  @IsString()
  @Length(1, 400)
  webhook: string;
}

class ChannelUpdate {
  @IsBoolean()
  enabled: boolean;

  @IsOptional()
  @IsString()
  @Length(1, 120)
  name?: string;
}

@Injectable()
export class Discord {
  private readonly key = Buffer.from(process.env.WEBHOOK_KEY ?? '', 'base64');

  encrypt(value: string) {
    const url = this.validate(value);
    if (this.key.length !== 32)
      throw new BadRequestException('Discord 암호화 키를 설정하세요.');
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.key, iv);
    const ciphertext = Buffer.concat([
      cipher.update(url.href, 'utf8'),
      cipher.final(),
    ]);
    return Buffer.concat([iv, cipher.getAuthTag(), ciphertext]);
  }

  async send(encrypted: Buffer, content: string) {
    const decipher = createDecipheriv(
      'aes-256-gcm',
      this.key,
      encrypted.subarray(0, 12),
    );
    decipher.setAuthTag(encrypted.subarray(12, 28));
    const value = Buffer.concat([
      decipher.update(encrypted.subarray(28)),
      decipher.final(),
    ]).toString('utf8');
    const response = await fetch(this.validate(value), {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(10000),
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ content, allowed_mentions: { parse: [] } }),
    });
    await response.body?.cancel();
    const delay = Number(response.headers.get('retry-after') ?? 0);
    return {
      status: response.status,
      delay: Number.isFinite(delay)
        ? Math.min(86400, Math.max(0, Math.ceil(delay)))
        : 0,
    };
  }

  private validate(value: string) {
    try {
      const url = new URL(value);
      if (
        url.origin !== 'https://discord.com' ||
        url.username ||
        url.password ||
        url.search ||
        url.hash ||
        !/^\/api\/webhooks\/[0-9]{15,25}\/[A-Za-z0-9_-]{20,200}$/.test(
          url.pathname,
        )
      )
        throw new Error();
      return url;
    } catch {
      throw new BadRequestException('유효한 Discord Webhook URL을 입력하세요.');
    }
  }
}

@Injectable()
export class NotificationWorker {
  private running = false;
  private readonly logger = new Logger(NotificationWorker.name);

  constructor(
    private readonly db: DataSource,
    private readonly discord: Discord,
    private readonly realtime: Realtime,
  ) {}

  @Interval(3000)
  async tick() {
    if (this.running || process.env.WORKERS_DISABLED === 'true') return;
    this.running = true;
    try {
      await this.processOne();
    } catch {
      this.logger.error('Notification dispatcher failed');
    } finally {
      this.running = false;
    }
  }

  async processOne() {
    const token = randomUUID();
    const job = await this.db.transaction('READ COMMITTED', async (tx) => {
      const [row] =
        await tx.query(`SELECT o.id,o.payload,o.attempts,c.encrypted_url,c.organization_id FROM notification_outbox o
        JOIN notification_channels c ON c.id=o.channel_id WHERE c.enabled=1 AND o.status='PENDING'
        AND o.next_attempt_at<=UTC_TIMESTAMP(3) AND (o.lease_until IS NULL OR o.lease_until<=UTC_TIMESTAMP(3))
        AND NOT EXISTS (SELECT 1 FROM notification_outbox earlier
          WHERE earlier.channel_id=o.channel_id AND earlier.status='PENDING' AND earlier.id<o.id)
        ORDER BY o.next_attempt_at,o.id LIMIT 1 FOR UPDATE OF o SKIP LOCKED`);
      if (!row) return;
      await tx.query(
        `UPDATE notification_outbox SET lease_token=?,lease_until=DATE_ADD(UTC_TIMESTAMP(3),INTERVAL 60 SECOND)
        WHERE id=?`,
        [token, row.id],
      );
      return row;
    });
    if (!job) return;
    let response: { status: number; delay: number } | undefined;
    try {
      response = await this.discord.send(
        job.encrypted_url,
        job.payload.content,
      );
    } catch {
      // Network errors may leave delivery uncertain. Record the failure with the regular retry policy.
    }
    const sent = await this.db.transaction(async (tx) => {
      const [active] = await tx.query(
        'SELECT id FROM notification_outbox WHERE id=? AND lease_token=? FOR UPDATE',
        [job.id, token],
      );
      if (!active) return;
      const attempt = job.attempts + 1;
      const code = response?.status;
      const success = code >= 200 && code < 300;
      const retry =
        !success && attempt < 5 && (!code || code === 429 || code >= 500);
      const status = success ? 'SENT' : retry ? 'PENDING' : 'FAILED';
      await tx.query(
        `INSERT INTO notification_deliveries(outbox_id,attempt,status,http_status) VALUES (?,?,?,?)`,
        [job.id, attempt, retry ? 'RETRY' : status, code ?? null],
      );
      await tx.query(
        `UPDATE notification_outbox SET status=?,attempts=?,lease_until=NULL,lease_token=NULL,
        next_attempt_at=DATE_ADD(UTC_TIMESTAMP(3),INTERVAL ? SECOND) WHERE id=?`,
        [
          status,
          attempt,
          Math.max(response?.delay ?? 0, 5 * 2 ** attempt),
          job.id,
        ],
      );
      return success;
    });
    if (sent)
      this.realtime.emit(job.organization_id, 'notification.sent', {
        deliveryId: job.id,
      });
  }
}

@Controller('notification-channels')
@UseGuards(AccessGuard)
export class NotificationsController {
  constructor(
    private readonly db: DataSource,
    private readonly organizations: Organizations,
    private readonly discord: Discord,
  ) {}

  @Get()
  async list(@UserId() user: string, @Query('organizationId') id?: string) {
    const org = await this.organizations.scope(user, id);
    return this.db.query(
      'SELECT id,name,enabled,created_at FROM notification_channels WHERE organization_id=? ORDER BY id',
      [org.id],
    );
  }

  @Get('deliveries')
  async history(@UserId() user: string, @Query('organizationId') id?: string) {
    const org = await this.organizations.scope(user, id);
    return this.db.query(
      `SELECT d.id,d.status,d.attempt,d.http_status,d.created_at,c.name
      FROM notification_deliveries d JOIN notification_outbox o ON o.id=d.outbox_id
      JOIN notification_channels c ON c.id=o.channel_id WHERE c.organization_id=?
      AND d.created_at>=DATE_SUB(UTC_TIMESTAMP(),INTERVAL ? DAY) ORDER BY d.id DESC LIMIT 100`,
      [org.id, plans[org.plan].retentionDays],
    );
  }

  @Post()
  add(
    @UserId() user: string,
    @Body() body: ChannelInput,
    @Query('organizationId') id?: string,
  ) {
    const encrypted = this.discord.encrypt(body.webhook);
    return this.db.transaction('READ COMMITTED', async (tx) => {
      const org = await this.organizations.lock(user, id, tx);
      const usage = await this.organizations.usage(org.id, tx);
      if (usage.channels >= plans[org.plan].channels)
        throw new ConflictException('Discord 채널 한도에 도달했습니다.');
      const result = await tx.query(
        'INSERT INTO notification_channels (organization_id,name,encrypted_url) VALUES (?,?,?)',
        [org.id, body.name, encrypted],
      );
      await this.organizations.audit(tx, org.id, user, 'CHANNEL_CREATED', {
        id: result.insertId,
      });
      return { id: String(result.insertId), name: body.name, enabled: true };
    });
  }

  @Patch(':id')
  update(
    @UserId() user: string,
    @Param('id') id: string,
    @Body() body: ChannelUpdate,
  ) {
    return this.db.transaction(async (tx) => {
      const channel = await this.requireChannel(tx, user, id);
      await tx.query(
        'UPDATE notification_channels SET name=COALESCE(?,name),enabled=? WHERE id=?',
        [body.name ?? null, body.enabled, id],
      );
      await this.organizations.audit(
        tx,
        channel.organization_id,
        user,
        'CHANNEL_UPDATED',
        { id },
      );
      return { id, name: body.name ?? channel.name, enabled: body.enabled };
    });
  }

  @Delete(':id')
  @HttpCode(204)
  async remove(@UserId() user: string, @Param('id') id: string) {
    await this.db.transaction(async (tx) => {
      const channel = await this.requireChannel(tx, user, id);
      await tx.query('DELETE FROM notification_channels WHERE id=?', [id]);
      await this.organizations.audit(
        tx,
        channel.organization_id,
        user,
        'CHANNEL_REMOVED',
        { id },
      );
    });
  }

  @Post(':id/test')
  async test(@UserId() user: string, @Param('id') id: string) {
    return this.db.transaction(async (tx) => {
      const channel = await this.requireChannel(tx, user, id);
      if (!channel.enabled)
        throw new BadRequestException('채널을 활성화하세요.');
      const bucket = Math.floor(Date.now() / 60000);
      await tx.query(
        `INSERT INTO notification_outbox (channel_id,event_key,payload,next_attempt_at)
        VALUES (?,?,JSON_OBJECT('content','✅ Obsera Discord 연결 테스트'),UTC_TIMESTAMP(3))
        ON DUPLICATE KEY UPDATE event_key=notification_outbox.event_key`,
        [id, `test:${bucket}`],
      );
      return { status: 'QUEUED' };
    });
  }

  private async requireChannel(tx: EntityManager, user: string, id: string) {
    const [channel] = await tx.query(
      `SELECT c.id,c.organization_id,c.name,c.enabled FROM notification_channels c
      JOIN organization_members m ON m.organization_id=c.organization_id
      WHERE c.id=? AND m.user_id=? AND m.role!='VIEWER'`,
      [validId(id), user],
    );
    if (!channel) throw new NotFoundException();
    return channel;
  }
}
