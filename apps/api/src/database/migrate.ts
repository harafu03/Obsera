import 'reflect-metadata';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { DataSource } from 'typeorm';
import { envFiles, validateEnv } from '../config/env';
import { createDataSource } from './database';

@Module({
  imports: [
    ConfigModule.forRoot({ envFilePath: envFiles, validate: validateEnv }),
  ],
})
class MigrationModule {}

async function migrate() {
  const app = await NestFactory.createApplicationContext(MigrationModule, {
    logger: ['error'],
  });
  let db: DataSource;
  try {
    db = await createDataSource(app.get(ConfigService)).initialize();
    for (const migration of await db.runMigrations())
      console.log(migration.name);
  } finally {
    if (db?.isInitialized) await db.destroy();
    await app.close();
  }
}

void migrate().catch((error: Error) => {
  console.error(error.message);
  process.exitCode = 1;
});
