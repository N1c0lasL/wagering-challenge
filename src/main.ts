import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { ApiExceptionFilter } from './api/api-exception.filter';
import { logEvent } from './api/logger';
import { ORM } from './api/tokens';
import { AppModule } from './app.module';
import { ProcessWagerTransaction } from './application/process-wager-transaction';
import type { Orm } from './infrastructure/database';

async function bootstrap(): Promise<void> {
  const app = await NestFactory.create(AppModule, { logger: ['error', 'warn'] });
  app.useGlobalFilters(new ApiExceptionFilter());

  const port = Number(process.env.PORT ?? 3000);
  await app.listen(port);
  logEvent('info', 'service_started', { port });

  // REFUND/ROLLBACK que esperam demais pela referência são rejeitados (TTL padrão: 15 minutos).
  const ttlMs = Number(process.env.PENDING_REFERENCE_TTL_MS ?? 15 * 60 * 1000);
  const processor = app.get(ProcessWagerTransaction);
  const sweeper = setInterval(() => {
    processor
      .expirePendingReferences(ttlMs)
      .then((count) => {
        if (count > 0) logEvent('info', 'pending_references_expired', { count });
      })
      .catch((error: { name?: string }) => {
        logEvent('error', 'expire_pending_failed', { errorName: error?.name });
      });
  }, 30_000);

  // Desligamento limpo: para de aceitar requisições, espera as em andamento e fecha o banco.
  const shutdown = async (signal: string): Promise<void> => {
    logEvent('info', 'shutting_down', { signal });
    clearInterval(sweeper);
    await app.close();
    await app.get<Orm>(ORM).close();
    process.exit(0);
  };
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));
}

bootstrap().catch((error: { name?: string }) => {
  logEvent('error', 'startup_failed', { errorName: error?.name });
  process.exit(1);
});