import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { ScheduleModule } from '@nestjs/schedule';
import { AppController } from './app.controller';
import { AppService } from './app.service';
import { envFiles, validateEnv } from './config/env';
import { AuthModule } from './auth/auth.module';
import { MonitorsController } from './monitors/monitors';
import { Realtime } from './realtime/realtime';
import { Retention } from './metrics/retention';
import { Checkers } from './checks/checkers';
import { CheckWorker } from './checks/worker';
import { DashboardController } from './dashboard/dashboard';
import {
  Discord,
  NotificationsController,
  NotificationWorker,
} from './notifications/notifications';
import {
  Organizations,
  OrganizationsController,
} from './organizations/organizations';
import { Domains, DomainsController } from './domains/domains';
import { DatabaseModule } from './database/database';
import { HealthController } from './health/health.controller';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      envFilePath: envFiles,
      validate: validateEnv,
    }),
    DatabaseModule,
    AuthModule,
    ScheduleModule.forRoot(),
  ],
  controllers: [
    AppController,
    HealthController,
    OrganizationsController,
    DomainsController,
    DashboardController,
    NotificationsController,
    MonitorsController,
  ],
  providers: [
    AppService,
    Organizations,
    Domains,
    Checkers,
    CheckWorker,
    Discord,
    NotificationWorker,
    Realtime,
    Retention,
  ],
})
export class AppModule {}
