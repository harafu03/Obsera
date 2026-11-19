import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { DataSource } from 'typeorm';
import { plans } from '../organizations/organizations';

@Injectable()
export class Retention {
  private readonly logger = new Logger(Retention.name);

  constructor(private readonly db: DataSource) {}

  @Cron('17 15 * * * *', { timeZone: 'UTC' })
  async prune() {
    if (process.env.WORKERS_DISABLED === 'true') return;
    try {
      for (const [plan, { retentionDays }] of Object.entries(plans)) {
        const scoped = `JOIN monitors m ON m.id=r.monitor_id JOIN domains d ON d.id=m.domain_id
          JOIN organizations o ON o.id=d.organization_id WHERE o.plan=?`;
        await this.db.query(
          `DELETE r FROM check_runs r ${scoped}
          AND r.checked_at<DATE_SUB(UTC_TIMESTAMP(),INTERVAL ? DAY)`,
          [plan, retentionDays],
        );
        await this.db.query(
          `DELETE r FROM incidents r ${scoped}
          AND r.resolved_at<DATE_SUB(UTC_TIMESTAMP(),INTERVAL ? DAY)`,
          [plan, retentionDays],
        );
        await this.db.query(
          `DELETE r FROM incident_events r ${scoped}
          AND r.incident_id IS NULL AND r.created_at<DATE_SUB(UTC_TIMESTAMP(),INTERVAL ? DAY)`,
          [plan, retentionDays],
        );
        await this.db.query(
          `DELETE x FROM notification_outbox x JOIN notification_channels c ON c.id=x.channel_id
          JOIN organizations o ON o.id=c.organization_id WHERE o.plan=? AND x.status IN ('SENT','FAILED')
          AND x.event_key NOT LIKE 'expiry:%' AND x.created_at<DATE_SUB(UTC_TIMESTAMP(),INTERVAL ? DAY)`,
          [plan, retentionDays],
        );
      }
      await this.db.query(
        'DELETE FROM refresh_sessions WHERE expires_at<UTC_TIMESTAMP(3)',
      );
      await this.db.query('DELETE FROM login_limits WHERE bucket<?', [
        Math.floor(Date.now() / 600000) - 2,
      ]);
      await this.db.query(
        'DELETE FROM metric_rollups WHERE bucket_at<DATE_SUB(UTC_TIMESTAMP(),INTERVAL 365 DAY)',
      );
    } catch {
      this.logger.error('Retention cleanup failed');
    }
  }
}
