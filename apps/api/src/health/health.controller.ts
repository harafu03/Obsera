import { Controller, Get, ServiceUnavailableException } from '@nestjs/common';
import { DataSource } from 'typeorm';

@Controller('health')
export class HealthController {
  constructor(private readonly db: DataSource) {}

  @Get()
  health() {
    return { status: 'ok' };
  }

  @Get('ready')
  async ready() {
    try {
      await this.db.query('SELECT id FROM monitors LIMIT 1');
      return { status: 'ready' };
    } catch {
      throw new ServiceUnavailableException(
        'Database unavailable or migrations pending',
      );
    }
  }
}
