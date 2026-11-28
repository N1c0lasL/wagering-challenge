import { ArgumentsHost, Catch, ExceptionFilter, HttpException } from '@nestjs/common';
import { ConnectionException } from '@mikro-orm/core';
import type { Response } from 'express';
import {
  IdempotencyConflictError,
  InvalidPayloadError,
  TransactionNotFoundError,
  WalletAlreadyExistsError,
  WalletNotFoundError,
} from '../application/errors';
import { DomainError } from '../domain/money';
import { logEvent } from './logger';
import { idempotencyConflictsTotal } from './metrics';

interface ApiError {
  status: number;
  code: string;
  message: string;
}

const TRANSIENT_CODES = new Set([
  'ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', 'EPIPE',
  '57P01', '57P03', '08000', '08001', '08003', '08004', '08006',
  '53300', // muitas conexões
  '40001', // falha de serialização
  '40P01', // deadlock
]);

function isTransient(error: unknown): boolean {
  if (error instanceof ConnectionException) return true;
  if (typeof error !== 'object' || error === null) return false;
  const { code, name } = error as { code?: unknown; name?: unknown };
  return (typeof code === 'string' && TRANSIENT_CODES.has(code)) || name === 'TimeoutError';
}

function classify(error: unknown): ApiError {
  if (error instanceof InvalidPayloadError || error instanceof DomainError) {
    return { status: 400, code: 'INVALID_PAYLOAD', message: error.message };
  }
  if (error instanceof WalletNotFoundError) {
    return { status: 404, code: 'WALLET_NOT_FOUND', message: 'Wallet not found' };
  }
  if (error instanceof TransactionNotFoundError) {
    return { status: 404, code: 'TRANSACTION_NOT_FOUND', message: 'Transaction not found' };
  }
  if (error instanceof WalletAlreadyExistsError) {
    return { status: 409, code: 'WALLET_ALREADY_EXISTS', message: 'Wallet already exists for this player and currency' };
  }
  if (error instanceof IdempotencyConflictError) {
    return { status: 409, code: 'IDEMPOTENCY_CONFLICT', message: 'Idempotency key or external id already used with a different payload' };
  }
  if (error instanceof HttpException) {
    const status = error.getStatus();
    const code = status === 400 ? 'INVALID_PAYLOAD' : status === 404 ? 'NOT_FOUND' : 'HTTP_ERROR';
    return { status, code, message: error.message };
  }
  if (typeof error === 'object' && error !== null) {
    const { type, code } = error as { type?: unknown; code?: unknown };
    if (type === 'entity.parse.failed') {
      return { status: 400, code: 'INVALID_PAYLOAD', message: 'Malformed JSON body' };
    }
    // Chave duplicada que escapou da checagem (corrida entre carteiras diferentes)
    if (code === '23505') {
      return { status: 409, code: 'IDEMPOTENCY_CONFLICT', message: 'Duplicate transaction' };
    }
  }
  if (isTransient(error)) {
    return { status: 503, code: 'SERVICE_UNAVAILABLE', message: 'Temporarily unavailable, retry with the same Idempotency-Key' };
  }
  return { status: 500, code: 'INTERNAL_ERROR', message: 'Internal error' };
}

@Catch()
export class ApiExceptionFilter implements ExceptionFilter {
  catch(exception: unknown, host: ArgumentsHost): void {
    const response = host.switchToHttp().getResponse<Response>();
    const { status, code, message } = classify(exception);

    if (exception instanceof IdempotencyConflictError) idempotencyConflictsTotal.inc();
    if (status === 503) response.setHeader('Retry-After', '1');
    if (status >= 500) {
      const details = exception as { name?: unknown; code?: unknown };
      logEvent('error', 'request_failed', {
        code,
        errorName: details?.name,
        errorCode: details?.code,
      });
    }

    response.status(status).json({ error: { code, message } });
  }
}