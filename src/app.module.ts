import { Module } from '@nestjs/common';
import { HealthController, MetricsController } from './api/health.controller';
import { ORM } from './api/tokens';
import { ProvidersController, WageringController } from './api/wagering.controller';
import { WalletsController } from './api/wallets.controller';
import { CreateWallet } from './application/create-wallet';
import { ProcessWagerTransaction } from './application/process-wager-transaction';
import { WageringQueries } from './application/wagering-queries';
import { createOrm, Orm } from './infrastructure/database';

@Module({
  controllers: [
    WalletsController,
    WageringController,
    ProvidersController,
    HealthController,
    MetricsController,
  ],
  providers: [
    { provide: ORM, useFactory: () => createOrm() },
    { provide: CreateWallet, useFactory: (orm: Orm) => new CreateWallet(orm.em), inject: [ORM] },
    {
      provide: ProcessWagerTransaction,
      useFactory: (orm: Orm) => new ProcessWagerTransaction(orm.em),
      inject: [ORM],
    },
    { provide: WageringQueries, useFactory: (orm: Orm) => new WageringQueries(orm.em), inject: [ORM] },
  ],
})
export class AppModule {}