import { describe, expect, test } from 'bun:test';
import { FailureCode } from './failure-code';
import { DomainError, Money } from './money';
import {
  CreateWagerTransactionProps,
  InvalidTransactionStateError,
  WagerTransaction,
  WagerTransactionKind as Kind,
  WagerTransactionStatus as Status,
} from './wager-transaction';
import { LedgerDirection } from './wallet-ledger-entry';

const brl = (amount: string) => Money.from({ amount, currency: 'BRL' });

const base = {
  providerId: 'provider-a',
  externalTransactionId: 'bet1',
  idempotencyKey: 'provider-a:bet1',
  payloadHash: 'hash1',
  walletId: 'w1',
  playerId: 'p1',
  roundId: 'r1',
  gameId: 'g1',
};

const makeTx = (overrides: Partial<CreateWagerTransactionProps> = {}) =>
  WagerTransaction.create({ ...base, kind: Kind.Bet, money: brl('25.00'), ...overrides });

const processed = (overrides: Partial<CreateWagerTransactionProps> = {}) => {
  const tx = makeTx(overrides);
  tx.markProcessed(undefined, new Date());
  return tx;
};

const makeRefund = (overrides: Partial<CreateWagerTransactionProps> = {}) =>
  makeTx({
    kind: Kind.Refund,
    externalTransactionId: 'refund1',
    idempotencyKey: 'provider-a:refund1',
    referenceExternalTransactionId: 'bet1',
    ...overrides,
  });

describe('WagerTransaction: criação', () => {
  test('nasce em PENDING', () => {
    expect(makeTx().status).toBe(Status.Pending);
  });

  test('OPENING não pode ser criado pela porta pública', () => {
    expect(() => makeTx({ kind: Kind.Opening })).toThrow(DomainError);
  });

  test('REFUND sem referência é recusado', () => {
    expect(() => makeTx({ kind: Kind.Refund })).toThrow(DomainError);
  });

  test('BET com referência é recusada', () => {
    expect(() => makeTx({ referenceExternalTransactionId: 'x' })).toThrow(DomainError);
  });

  test('valor zero é recusado', () => {
    expect(() => makeTx({ money: brl('0.00') })).toThrow(DomainError);
  });
});

describe('WagerTransaction: transições', () => {
  test('PENDING -> PROCESSED', () => {
    const tx = makeTx();
    tx.markProcessed(undefined, new Date());
    expect(tx.status).toBe(Status.Processed);
    expect(tx.isTerminal()).toBe(true);
  });

  test('estado final não muda mais', () => {
    const tx = processed();
    expect(() => tx.markProcessed(undefined, new Date())).toThrow(InvalidTransactionStateError);
    expect(() => tx.reject(FailureCode.InsufficientFunds)).toThrow(InvalidTransactionStateError);
  });

  test('REJECTED guarda o código e também é final', () => {
    const tx = makeTx();
    tx.reject(FailureCode.InsufficientFunds);
    expect(tx.status).toBe(Status.Rejected);
    expect(tx.failureCode).toBe(FailureCode.InsufficientFunds);
    expect(() => tx.fail(FailureCode.InternalError)).toThrow(InvalidTransactionStateError);
  });

  test('PENDING_REFERENCE só vale para REFUND e ROLLBACK', () => {
    expect(() => makeTx().markPendingReference()).toThrow(DomainError);
    const refund = makeRefund();
    refund.markPendingReference();
    expect(refund.status).toBe(Status.PendingReference);
  });

  test('PENDING_REFERENCE ainda pode virar PROCESSED', () => {
    const refund = makeRefund();
    refund.markPendingReference();
    refund.markProcessed('bet-internal-id', new Date());
    expect(refund.status).toBe(Status.Processed);
    expect(refund.referenceTransactionId).toBe('bet-internal-id');
  });
});

describe('WagerTransaction: regras', () => {
  test('LOSS não afeta o saldo', () => {
    expect(makeTx({ kind: Kind.Loss }).affectsBalance()).toBe(false);
    expect(makeTx().affectsBalance()).toBe(true);
  });

  test('direção do lançamento', () => {
    expect(makeTx().ledgerDirectionFor()).toBe(LedgerDirection.Debit);
    expect(makeTx({ kind: Kind.Win }).ledgerDirectionFor()).toBe(LedgerDirection.Credit);
    expect(makeRefund().ledgerDirectionFor()).toBe(LedgerDirection.Credit);
  });

  test('ROLLBACK é o inverso da referência', () => {
    const rollback = makeTx({
      kind: Kind.Rollback,
      externalTransactionId: 'rb1',
      referenceExternalTransactionId: 'x',
    });
    const bet = processed();
    const win = processed({ kind: Kind.Win, externalTransactionId: 'win1' });
    expect(rollback.ledgerDirectionFor(bet)).toBe(LedgerDirection.Credit); // desfaz débito
    expect(rollback.ledgerDirectionFor(win)).toBe(LedgerDirection.Debit); // desfaz crédito
  });

  test('payload diferente é detectado', () => {
    const tx = makeTx();
    expect(tx.matchesPayload('hash1')).toBe(true);
    expect(tx.matchesPayload('outro')).toBe(false);
  });
});

describe('WagerTransaction: validação da referência', () => {
  test('referência correta passa', () => {
    expect(makeRefund().checkReference(processed())).toBeUndefined();
  });

  test('outro jogador -> REFERENCE_MISMATCH', () => {
    const bet = processed({ playerId: 'outro' });
    expect(makeRefund().checkReference(bet)).toBe(FailureCode.ReferenceMismatch);
  });

  test('outra rodada -> REFERENCE_MISMATCH', () => {
    const bet = processed({ roundId: 'outra' });
    expect(makeRefund().checkReference(bet)).toBe(FailureCode.ReferenceMismatch);
  });

  test('REFUND só referencia BET', () => {
    const win = processed({ kind: Kind.Win, externalTransactionId: 'win1' });
    expect(makeRefund().checkReference(win)).toBe(FailureCode.InvalidReferenceKind);
  });

  test('referência não processada -> REFERENCE_NOT_PROCESSED', () => {
    expect(makeRefund().checkReference(makeTx())).toBe(FailureCode.ReferenceNotProcessed);
  });

  test('valor diferente -> AMOUNT_MISMATCH', () => {
    const bet = processed({ money: brl('30.00') });
    expect(makeRefund().checkReference(bet)).toBe(FailureCode.AmountMismatch);
  });
});