import { MigrationInterface, QueryRunner } from 'typeorm';

const id = 'BIGINT UNSIGNED';
const date = 'DATETIME(3)';
const created = `created_at ${date} NOT NULL DEFAULT CURRENT_TIMESTAMP(3)`;
const pk = `id ${id} NOT NULL AUTO_INCREMENT PRIMARY KEY`;
const fk = (field: string, table: string) =>
  `FOREIGN KEY (${field}) REFERENCES ${table}(id) ON DELETE CASCADE`;

const tables: [string, string][] = [
  [
    'users',
    `${pk}, email VARCHAR(254) NOT NULL UNIQUE, password_hash VARCHAR(255) NOT NULL, ${created}`,
  ],
  [
    'organizations',
    `${pk}, name VARCHAR(120) NOT NULL, plan ENUM('FREE','PRO') NOT NULL DEFAULT 'FREE', ${created}`,
  ],
  [
    'organization_members',
    `organization_id ${id} NOT NULL, user_id ${id} NOT NULL,
    role ENUM('OWNER','ADMIN','VIEWER') NOT NULL, PRIMARY KEY(organization_id,user_id),
    ${fk('organization_id', 'organizations')}, ${fk('user_id', 'users')}`,
  ],
  [
    'projects',
    `${pk}, organization_id ${id} NOT NULL, name VARCHAR(120) NOT NULL,
    ${created}, UNIQUE (id,organization_id), ${fk('organization_id', 'organizations')}`,
  ],
  [
    'domains',
    `${pk}, organization_id ${id} NOT NULL, project_id ${id} NOT NULL,
    hostname VARCHAR(253) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    scheme ENUM('http','https') NOT NULL, label VARCHAR(120), ${created},
    UNIQUE(organization_id,hostname), ${fk('organization_id', 'organizations')},
    FOREIGN KEY(project_id,organization_id) REFERENCES projects(id,organization_id) ON DELETE CASCADE`,
  ],
  [
    'monitors',
    `${pk}, domain_id ${id} NOT NULL, type ENUM('HTTP','SSL','DNS','DOMAIN_EXPIRY') NOT NULL,
    status ENUM('PENDING','UP','DEGRADED','DOWN','RECOVERING','PAUSED','UNKNOWN') NOT NULL DEFAULT 'PENDING',
    interval_seconds INT UNSIGNED NOT NULL, timeout_ms INT UNSIGNED NOT NULL DEFAULT 10000,
    next_check_at ${date} NOT NULL, last_checked_at ${date},
    consecutive_failures INT UNSIGNED NOT NULL DEFAULT 0, consecutive_successes INT UNSIGNED NOT NULL DEFAULT 0,
    enabled BOOLEAN NOT NULL DEFAULT TRUE, settings JSON, UNIQUE(domain_id,type),
    INDEX due(enabled,next_check_at), ${fk('domain_id', 'domains')}`,
  ],
  [
    'check_runs',
    `${pk}, monitor_id ${id} NOT NULL, scheduled_at ${date} NOT NULL,
    checked_at ${date} NOT NULL, outcome ENUM('SUCCESS','FAILURE','UNKNOWN') NOT NULL,
    duration_ms INT UNSIGNED, details JSON NOT NULL, UNIQUE(monitor_id,scheduled_at),
    INDEX monitor_history(monitor_id,checked_at), ${fk('monitor_id', 'monitors')}`,
  ],
  [
    'incidents',
    `${pk}, monitor_id ${id} NOT NULL, opened_at ${date} NOT NULL, resolved_at ${date},
    cause VARCHAR(255) NOT NULL, is_open TINYINT GENERATED ALWAYS AS
      (CASE WHEN resolved_at IS NULL THEN 1 ELSE NULL END) VIRTUAL,
    UNIQUE(monitor_id,is_open), INDEX history(monitor_id,opened_at), ${fk('monitor_id', 'monitors')}`,
  ],
  [
    'incident_events',
    `${pk}, monitor_id ${id} NOT NULL, incident_id ${id}, kind VARCHAR(40) NOT NULL,
    details JSON NOT NULL, ${created}, ${fk('monitor_id', 'monitors')}, ${fk('incident_id', 'incidents')}`,
  ],
  [
    'notification_channels',
    `${pk}, organization_id ${id} NOT NULL, name VARCHAR(120) NOT NULL,
    encrypted_url VARBINARY(2048) NOT NULL, enabled BOOLEAN NOT NULL DEFAULT TRUE, ${created},
    ${fk('organization_id', 'organizations')}`,
  ],
  [
    'monitor_channels',
    `monitor_id ${id} NOT NULL, channel_id ${id} NOT NULL, PRIMARY KEY(monitor_id,channel_id),
    ${fk('monitor_id', 'monitors')}, ${fk('channel_id', 'notification_channels')}`,
  ],
  [
    'notification_outbox',
    `${pk}, channel_id ${id} NOT NULL, event_key VARCHAR(160) CHARACTER SET ascii NOT NULL,
    payload JSON NOT NULL, status ENUM('PENDING','SENT','FAILED') NOT NULL DEFAULT 'PENDING',
    attempts INT UNSIGNED NOT NULL DEFAULT 0, next_attempt_at ${date} NOT NULL,
    lease_until ${date}, lease_token CHAR(36), ${created}, UNIQUE(channel_id,event_key),
    INDEX dispatch(status,next_attempt_at), ${fk('channel_id', 'notification_channels')}`,
  ],
  [
    'notification_deliveries',
    `${pk}, outbox_id ${id} NOT NULL, attempt INT UNSIGNED NOT NULL,
    status VARCHAR(24) NOT NULL, http_status SMALLINT UNSIGNED, ${created},
    UNIQUE(outbox_id,attempt), ${fk('outbox_id', 'notification_outbox')}`,
  ],
  [
    'refresh_sessions',
    `${pk}, user_id ${id} NOT NULL, family CHAR(36) NOT NULL,
    token_hash BINARY(32) NOT NULL UNIQUE, expires_at ${date} NOT NULL, used_at ${date}, revoked_at ${date},
    INDEX family_sessions(family), ${fk('user_id', 'users')}`,
  ],
  [
    'metric_rollups',
    `monitor_id ${id} NOT NULL, bucket_at ${date} NOT NULL,
    samples INT UNSIGNED NOT NULL, successes INT UNSIGNED NOT NULL, unknowns INT UNSIGNED NOT NULL,
    latency_samples INT UNSIGNED NOT NULL, latency_total BIGINT UNSIGNED NOT NULL,
    latency_min INT UNSIGNED, latency_max INT UNSIGNED,
    PRIMARY KEY(monitor_id,bucket_at), ${fk('monitor_id', 'monitors')}`,
  ],
  [
    'monitor_leases',
    `monitor_id ${id} PRIMARY KEY, token CHAR(36) NOT NULL,
    expires_at ${date} NOT NULL, ${fk('monitor_id', 'monitors')}`,
  ],
  [
    'audit_logs',
    `${pk}, organization_id ${id}, user_id ${id}, action VARCHAR(60) NOT NULL,
    details JSON NOT NULL, ${created}, ${fk('organization_id', 'organizations')},
    FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE SET NULL`,
  ],
];

export class Initial1795071600000 implements MigrationInterface {
  async up(runner: QueryRunner) {
    for (const [name, definition] of tables) {
      await runner.query(
        `CREATE TABLE IF NOT EXISTS ${name} (${definition}) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
      );
    }
  }

  async down(runner: QueryRunner) {
    for (const [name] of [...tables].reverse())
      await runner.query(`DROP TABLE ${name}`);
  }
}
