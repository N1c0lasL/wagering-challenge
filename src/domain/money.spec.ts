import { describe, expect, test } from 'bun:test';
import { CurrencyMismatchError, InvalidMoneyError, Money } from './money';

const brl = (amount: string) => Money.from({ amount, currency: 'BRL' });

describe('Money', () => {
  test('soma sem erro de ponto flutuante', () => {
    expect(brl('0.10').add(brl('0.20')).toJSON().amount).toBe('0.30');
  });

  test('normaliza para 2 casas', () => {
    expect(brl('25').toJSON().amount).toBe('25.00');
  });

  test('subtração pode resultar em negativo (usado pela Wallet para rejeitar)', () => {
    expect(brl('10.00').subtract(brl('20.00')).isNegative()).toBe(true);
  });

  test('é imutável: operações devolvem nova instância', () => {
    const a = brl('10.00');
    a.add(brl('5.00'));
    expect(a.toJSON().amount).toBe('10.00');
  });

  test('moedas diferentes lançam erro de domínio', () => {
    const usd = Money.from({ amount: '1.00', currency: 'USD' });
    expect(() => brl('1.00').add(usd)).toThrow(CurrencyMismatchError);
  });

  test.each(['', 'NaN', 'Infinity', '1e5', '-5.00', '1.234', 'abc', ' 1.00'])(
    'rejeita amount inválido: "%s"',
    (amount) => {
      expect(() => brl(amount)).toThrow(InvalidMoneyError);
    },
  );
});