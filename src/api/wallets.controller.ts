import { Body, Controller, Get, HttpCode, Inject, Param, ParseUUIDPipe, Post, Query, UseGuards } from '@nestjs/common';
import { CreateWallet } from '../application/create-wallet';
import { InvalidPayloadError } from '../application/errors';
import { WageringQueries } from '../application/wagering-queries';
import { NoopAuthGuard } from './auth.guard';
import { CreateWalletDto } from './dto';
import { DtoPipe } from './dto.pipe';
import { logEvent } from './logger';
import { reconciliationDivergencesTotal } from './metrics';

function parseLimit(raw: string | undefined): number {
  if (raw === undefined) return 50;
  if (!/^\d+$/.test(raw)) throw new InvalidPayloadError('limit must be an integer');
  const limit = Number(raw);
  if (limit < 1 || limit > 200) throw new InvalidPayloadError('limit must be between 1 and 200');
  return limit;
}

@Controller('wallets')
@UseGuards(NoopAuthGuard)
export class WalletsController {
  constructor(
    @Inject(CreateWallet) private readonly createWallet: CreateWallet,
    @Inject(WageringQueries) private readonly queries: WageringQueries,
  ) {}

  @Post()
  @HttpCode(201)
  create(@Body(new DtoPipe(CreateWalletDto)) body: CreateWalletDto) {
    return this.createWallet.execute(body);
  }

  @Get(':walletId')
  get(@Param('walletId', new ParseUUIDPipe()) walletId: string) {
    return this.queries.getWallet(walletId);
  }

  @Get(':walletId/ledger')
  ledger(
    @Param('walletId', new ParseUUIDPipe()) walletId: string,
    @Query('cursor') cursor?: string,
    @Query('limit') limit?: string,
  ) {
    return this.queries.getLedger(walletId, cursor, parseLimit(limit));
  }

  @Post(':walletId/reconciliation')
  @HttpCode(200)
  async reconcile(@Param('walletId', new ParseUUIDPipe()) walletId: string) {
    const report = await this.queries.reconcile(walletId);
    if (!report.consistent) {
      // Divergência nunca é corrigida em silêncio: vai para o log, a métrica e a resposta.
      reconciliationDivergencesTotal.inc();
      logEvent('error', 'reconciliation_divergence', {
        walletId,
        difference: report.difference.amount,
        checkedEntries: report.checkedEntries,
      });
    }
    return report;
  }
}