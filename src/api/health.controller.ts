import { Controller, Get, Inject, Res } from '@nestjs/common';
import type { Response } from 'express';
import type { Orm } from '../infrastructure/database';
import { registry } from './metrics';
import { ORM } from './tokens';

@Controller('health')
export class HealthController {
  constructor(@Inject(ORM) private readonly orm: Orm) {}

  // Processo vivo. Não toca em nada externo.
  @Get('live')
  live() {
    return { status: 'ok' };
  }

  // Pronto para receber tráfego: o PostgreSQL responde? (SQS entra quando a fila existir)
  @Get('ready')
  async ready(@Res({ passthrough: true }) res: Response) {
    let postgres: 'up' | 'down' = 'up';
    try {
      await this.orm.em.getConnection().execute('SELECT 1');
    } catch {
      postgres = 'down';
    }
    const ok = postgres === 'up';
    res.status(ok ? 200 : 503);
    return { status: ok ? 'ok' : 'unavailable', checks: { postgres } };
  }
}

@Controller('metrics')
export class MetricsController {
  @Get()
  async metrics(@Res() res: Response): Promise<void> {
    res.setHeader('Content-Type', registry.contentType);
    res.send(await registry.metrics());
  }
}