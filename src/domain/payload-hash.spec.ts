import { describe, expect, test } from 'bun:test';
import { Money } from './money';
import { computePayloadHash, WagerPayload } from './payload-hash';

const payload: WagerPayload = {
  providerId: 'provider-a',
  externalTransactionId: 't1',
  playerId: 'p1',
  walletId: 'w1',
  roundId: 'r1',
  gameId: 'g1',
  kind: 'BET',
  money: Money.from({ amount: '25.00', currency: 'BRL' }),
};

describe('computePayloadHash', () => {
  test('mesmo conteúdo gera o mesmo hash', () => {
    expect(computePayloadHash({ ...payload })).toBe(computePayloadHash(payload));
  });

  test('"25" e "25.00" geram o mesmo hash', () => {
    const other = { ...payload, money: Money.from({ amount: '25', currency: 'BRL' }) };
    expect(computePayloadHash(other)).toBe(computePayloadHash(payload));
  });

  test('valor diferente gera hash diferente', () => {
    const other = { ...payload, money: Money.from({ amount: '26.00', currency: 'BRL' }) };
    expect(computePayloadHash(other)).not.toBe(computePayloadHash(payload));
  });

  test('tipo diferente gera hash diferente', () => {
    expect(computePayloadHash({ ...payload, kind: 'WIN' })).not.toBe(computePayloadHash(payload));
  });
});