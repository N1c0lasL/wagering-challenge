import { createHash } from 'node:crypto';
import { Money } from './money';

// Só os campos de negócio. O header Idempotency-Key e metadados de transporte NÃO entram.
export interface WagerPayload {
  providerId: string;
  externalTransactionId: string;
  playerId: string;
  walletId: string;
  roundId: string;
  gameId: string;
  kind: string;
  money: Money;
  referenceExternalTransactionId?: string;
}

// Algoritmo: JSON com as chaves em ordem alfabética (canônico) -> SHA-256 em hexadecimal.
export function computePayloadHash(payload: WagerPayload): string {
  const money = payload.money.toJSON(); // já normalizado: "25" vira "25.00"
  const canonical = JSON.stringify({
    amount: money.amount,
    currency: money.currency,
    externalTransactionId: payload.externalTransactionId,
    gameId: payload.gameId,
    kind: payload.kind,
    playerId: payload.playerId,
    providerId: payload.providerId,
    referenceExternalTransactionId: payload.referenceExternalTransactionId ?? null,
    roundId: payload.roundId,
    walletId: payload.walletId,
  });
  return createHash('sha256').update(canonical).digest('hex');
}