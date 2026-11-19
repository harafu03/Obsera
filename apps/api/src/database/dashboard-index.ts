import { MigrationInterface, QueryRunner } from 'typeorm';

export class DashboardIndex1795071600003 implements MigrationInterface {
  async up(runner: QueryRunner) {
    await runner.query(
      'CREATE INDEX monitor_status_history ON incident_events (monitor_id,kind,created_at,id)',
    );
  }

  async down(runner: QueryRunner) {
    await runner.query('DROP INDEX monitor_status_history ON incident_events');
  }
}
