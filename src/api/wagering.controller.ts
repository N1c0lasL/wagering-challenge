import { randomUUID } from 'node:crypto';
import { Body, Controller, Get, Headers, Inject, Param, ParseUUIDPipe, Post, Res, UseGuards } from '@nestjs/common';
import type { Response } from 'express';
import { InvalidPayloadError } from '../application/errors';
import { ProcessWagerTransaction } from '../application/process-wager-transaction';
import { WageringQueries } from '../application/wagering-queries';
import { PROVIDER_ACTION_BY_CODE } from '../domain/failure-code';
import { WagerTransactionStatus as Status } from '../domain/wager-transaction';
import { NoopAuthGuard } from './auth.guard';
import { SubmitTransactionDto } from './dto';
import { DtoPipe } from './dto.pipe';
import { logEvent } from './logger';
import { duplicatesTotal, processingDuration, transactionsTotal } from './metrics';

function httpStatusFor(status: Status): number {
  switch (status) {
    case Status.Processed:
      return 200;
    case Status.Pending:
    case Status.PendingReference:
      return 202;
    case Status.Rejected:
      return 422;
    default:
      return 500;
  }
}

@Controller('wagering')
@UseGuards(NoopAuthGuard)
export class WageringController {
  constructor(
    @Inject(ProcessWagerTransaction) private readonly processor: ProcessWagerTransaction,
    @Inject(WageringQueries) private readonly queries: WageringQueries,
  ) {}

  @Post('transactions')
  async submit(
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Headers('x-correlation-id') correlationHeader: string | undefined,
    @Body(new DtoPipe(SubmitTransactionDto)) body: SubmitTransactionDto,
    @Res({ passthrough: true }) res: Response,
  ) {
    if (!idempotencyKey || idempotencyKey.trim() === '' || idempotencyKey.length > 255) {
      throw new InvalidPayloadError('Idempotency-Key header is required (max 255 characters)');
    }
    const correlationId = correlationHeader ?? randomUUID();

    const stopTimer = processingDuration.startTimer();
    let result;
    try {
      result = await this.processor.execute({ idempotencyKey, ...body });
    } finally {
      stopTimer();
    }

    transactionsTotal.inc({ status: result.status });
    if (result.idempotentReplay) duplicatesTotal.inc();
    logEvent('info', 'wager_transaction_handled', {
      correlationId,
      transactionId: result.transactionId,
      walletId: body.walletId,
      providerId: body.providerId,
      status: result.status,
      idempotentReplay: result.idempotentReplay,
    });

    res.status(httpStatusFor(result.status));
    return {
      transactionId: result.transactionId,
      status: result.status,
      balance: result.balance,
      idempotentReplay: result.idempotentReplay,
      ...(result.failureCode
        ? { failureCode: result.failureCode, providerAction: PROVIDER_ACTION_BY_CODE[result.failureCode] }
        : {}),
    };
  }

  @Get('transactions/:transactionId')
  get(@Param('transactionId', new ParseUUIDPipe()) transactionId: string) {
    return this.queries.getTransactionById(transactionId);
  }
}

@Controller('providers')
@UseGuards(NoopAuthGuard)
export class ProvidersController {
  constructor(@Inject(WageringQueries) private readonly queries: WageringQueries) {}

  @Get(':providerId/wagering/transactions/:externalTransactionId')
  get(
    @Param('providerId') providerId: string,
    @Param('externalTransactionId') externalTransactionId: string,
  ) {
    return this.queries.getTransactionByExternalId(providerId, externalTransactionId);
  }
}