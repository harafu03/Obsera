import { Global, Inject, Module, OnApplicationShutdown } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DataSource } from 'typeorm';
import { LoginLimits1795071600001 } from './login-limits';
import { DashboardIndex1795071600003 } from './dashboard-index';
import { UserContact1795071600002 } from './user-contact';
import { Initial1795071600000 } from './initial';

export function createDataSource(config: ConfigService) {
  return new DataSource({
    type: 'mysql',
    host: config.get('DB_HOST', '127.0.0.1'),
    port: Number(config.get('DB_PORT', 3306)),
    username: config.get('DB_USER', 'obsera'),
    password: config.get('DB_PASSWORD', 'obsera_dev_only'),
    database: config.get('DB_NAME', 'obsera'),
    timezone: 'Z',
    supportBigNumbers: true,
    bigNumberStrings: true,
    synchronize: false,
    migrations: [
      Initial1795071600000,
      LoginLimits1795071600001,
      UserContact1795071600002,
      DashboardIndex1795071600003,
    ],
    migrationsTransactionMode: 'none',
  });
}

@Global()
@Module({
  providers: [
    {
      provide: DataSource,
      inject: [ConfigService],
      useFactory: async (config: ConfigService) =>
        createDataSource(config).initialize(),
    },
  ],
  exports: [DataSource],
})
export class DatabaseModule implements OnApplicationShutdown {
  constructor(@Inject(DataSource) private readonly db: DataSource) {}

  async onApplicationShutdown() {
    if (this.db.isInitialized) await this.db.destroy();
  }
}
