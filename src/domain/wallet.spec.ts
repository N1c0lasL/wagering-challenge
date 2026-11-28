import { describe, expect, test } from 'bun:test';
import { DomainError, Money } from './money';
import { InsufficientFundsError, Wallet } from './wallet';
import { LedgerDirection } from './wallet-ledger-entry';

const brl = (amount: string) => Money.from({ amount, currency: 'BRL' });
const newWallet = (balance = '100.00') =>
  Wallet.open({ id: 'w1', playerId: 'p1', initialBalance: brl(balance) });

describe('Wallet', () => {
  test('nasce com version 1', () => {
    expect(newWallet().version).toBe(1);
  });

  test('débito reduz o saldo e gera extrato coerente', () => {
    const wallet = newWallet('100.00');
    const entry = wallet.debit(brl('25.00'), 't1');
    expect(wallet.balance.toJSON().amount).toBe('75.00');
    expect(entry.direction).toBe(LedgerDirection.Debit);
    expect(entry.balanceBefore.toJSON().amount).toBe('100.00');
    expect(entry.balanceAfter.toJSON().amount).toBe('75.00');
    expect(entry.isBalanced()).toBe(true);
  });

  test('crédito aumenta o saldo', () => {
    const wallet = newWallet('100.00');
    wallet.credit(brl('50.00'), 't1');
    expect(wallet.balance.toJSON().amount).toBe('150.00');
  });

  test('saldo insuficiente lança erro e NÃO muda saldo nem version', () => {
    const wallet = newWallet('100.00');
    expect(() => wallet.debit(brl('100.01'), 't1')).toThrow(InsufficientFundsError);
    expect(wallet.balance.toJSON().amount).toBe('100.00');
    expect(wallet.version).toBe(1);
  });

  test('pode gastar exatamente o saldo todo', () => {
    const wallet = newWallet('100.00');
    wallet.debit(brl('100.00'), 't1');
    expect(wallet.balance.isZero()).toBe(true);
  });

  test('version só sobe quando o saldo muda', () => {
    const wallet = newWallet('100.00');
    wallet.debit(brl('10.00'), 't1');
    wallet.credit(brl('5.00'), 't2');
    expect(wallet.version).toBe(3);
  });

  test('moeda diferente da carteira é recusada', () => {
    const usd = Money.from({ amount: '10.00', currency: 'USD' });
    expect(() => newWallet().debit(usd, 't1')).toThrow(DomainError);
  });

  test('valor zero é recusado', () => {
    expect(() => newWallet().credit(brl('0.00'), 't1')).toThrow(DomainError);
  });
});