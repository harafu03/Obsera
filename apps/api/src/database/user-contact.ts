import { MigrationInterface, QueryRunner } from 'typeorm';

export class UserContact1795071600002 implements MigrationInterface {
  async up(runner: QueryRunner) {
    await runner.query(`ALTER TABLE users
      ADD COLUMN phone_number VARCHAR(16) NULL,
      ADD COLUMN is_verified BOOLEAN NOT NULL DEFAULT TRUE`);
  }

  async down(runner: QueryRunner) {
    await runner.query(
      'ALTER TABLE users DROP COLUMN phone_number, DROP COLUMN is_verified',
    );
  }
}
