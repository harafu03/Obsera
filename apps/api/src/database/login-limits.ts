import { MigrationInterface, QueryRunner } from 'typeorm';

export class LoginLimits1795071600001 implements MigrationInterface {
  async up(runner: QueryRunner) {
    await runner.query(`CREATE TABLE login_limits (
      client_key BINARY(32) NOT NULL, bucket BIGINT UNSIGNED NOT NULL, attempts INT UNSIGNED NOT NULL,
      PRIMARY KEY(client_key,bucket), INDEX retention(bucket)
    ) ENGINE=InnoDB`);
  }

  async down(runner: QueryRunner) {
    await runner.query('DROP TABLE login_limits');
  }
}
