import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import { randomUUID } from 'node:crypto';
import { FailureCode } from '../domain/failure-code';
import { createOrm } from '../infrastructure/database';
import { CreateWallet } from './create-wallet';
import { IdempotencyConflictError, WalletAlreadyExistsError } from './errors';
import { ProcessWagerTransaction } from './process-wager-transaction';

// Os testes usam um banco separado, para nunca apagar os dados de desenvolvimento.
process.env.DATABASE_URL =
  process.env.TEST_DATABASE_URL ?? 'postgresql://wagering:wagering@localhost:5432/wagering_test';

let orm: Awaited<ReturnType<typeof createOrm>>;
let createWallet: CreateWallet;
let processor: ProcessWagerTransaction;

beforeAll(async () => {
  orm = await createOrm();
  await orm.migrator.up();
  createWallet = new CreateWallet(orm.em);
  processor = new ProcessWagerTransaction(orm.em);
});

afterAll(async () => {
  await orm.close();
});

beforeEach(async () => {
  await orm.em
    .getConnection()
    .execute('TRUNCATE wallet_ledger_entries, wager_transactions, wallets');
});

// ---------- ajudantes ----------

type WalletRef = { id: string; playerId: string };

const brl = (amount: string) => ({ amount, currency: 'BRL' });

function openWallet(balance: string) {
  return createWallet.execute({ playerId: randomUUID(), initialBalance: brl(balance) });
}

function submit(
  wallet: WalletRef,
  externalId: string,
  kind: string,
  amount: string,
  reference?: string,
  currency = 'BRL',
) {
  return processor.execute({
    idempotencyKey: `provider-a:${externalId}`,
    providerId: 'provider-a',
    externalTransactionId: externalId,
    playerId: wallet.playerId,
    walletId: wallet.id,
    roundId: 'round-1',
    gameId: 'game-1',
    kind,
    money: { amount, currency },
    referenceExternalTransactionId: reference,
  });
}

async function rows<T>(sql: string, params: unknown[] = []): Promise<T[]> {
  return (await orm.em.getConnection().execute(sql, params)) as unknown as T[];
}

async function balanceOf(walletId: string): Promise<string> {
  const [row] = await rows<{ balance: string }>(
    'SELECT balance::text AS balance FROM wallets WHERE id = ?',
    [walletId],
  );
  return row.balance;
}

async function debitCount(walletId: string): Promise<number> {
  const [row] = await rows<{ n: number }>(
    `SELECT count(*)::int AS n FROM wallet_ledger_entries WHERE wallet_id = ? AND direction = 'DEBIT'`,
    [walletId],
  );
  return row.n;
}

// Invariante final: o saldo da carteira tem que ser igual ao saldo reconstruído pelo extrato.
async function expectBalanceMatchesLedger(walletId: string): Promise<void> {
  const [row] = await rows<{ balance: string; ledger: string }>(
    `SELECT w.balance::text AS balance,
            COALESCE(SUM(CASE WHEN l.direction = 'CREDIT' THEN l.amount ELSE -l.amount END), 0.00)::text AS ledger
     FROM wallets w
     LEFT JOIN wallet_ledger_entries l ON l.wallet_id = w.id
     WHERE w.id = ?
     GROUP BY w.id`,
    [walletId],
  );
  expect(row.ledger).toBe(row.balance);
}

// ---------- testes ----------

describe('Carteira', () => {
  test('cria com saldo inicial, extrato de abertura e version 1', async () => {
    const wallet = await openWallet('1000.00');
    expect(wallet.version).toBe(1);
    expect(await balanceOf(wallet.id)).toBe('1000.00');
    await expectBalanceMatchesLedger(wallet.id);
  });

  test('carteira duplicada (mesmo jogador e moeda) é conflito', async () => {
    const playerId = randomUUID();
    await createWallet.execute({ playerId, initialBalance: brl('10.00') });
    await expect(
      createWallet.execute({ playerId, initialBalance: brl('10.00') }),
    ).rejects.toThrow(WalletAlreadyExistsError);
  });

  test('o banco recusa alterar ou apagar o extrato', async () => {
    const wallet = await openWallet('100.00');
    await expect(rows('UPDATE wallet_ledger_entries SET amount = 1')).rejects.toThrow();
    await expect(rows('DELETE FROM wallet_ledger_entries')).rejects.toThrow();
    await expectBalanceMatchesLedger(wallet.id);
  });
});

describe('Concorrência', () => {
  test('duas apostas de 80 com saldo 100: uma passa, a outra é rejeitada', async () => {
    const wallet = await openWallet('100.00');
    const results = await Promise.all([
      submit(wallet, 'bet-a', 'BET', '80.00'),
      submit(wallet, 'bet-b', 'BET', '80.00'),
    ]);

    expect(results.map((r) => r.status).sort()).toEqual(['PROCESSED', 'REJECTED']);
    const rejected = results.find((r) => r.status === 'REJECTED');
    expect(rejected?.failureCode).toBe(FailureCode.InsufficientFunds);
    expect(await balanceOf(wallet.id)).toBe('20.00');
    expect(await debitCount(wallet.id)).toBe(1);
    await expectBalanceMatchesLedger(wallet.id);
  });

  test('a mesma aposta enviada 50 vezes em paralelo gera um único débito', async () => {
    const wallet = await openWallet('100.00');
    const results = await Promise.all(
      Array.from({ length: 50 }, () => submit(wallet, 'bet-1', 'BET', '25.00')),
    );

    expect(results.filter((r) => !r.idempotentReplay)).toHaveLength(1);
    expect(results.filter((r) => r.idempotentReplay)).toHaveLength(49);
    expect(new Set(results.map((r) => r.transactionId)).size).toBe(1);
    expect(await balanceOf(wallet.id)).toBe('75.00');
    expect(await debitCount(wallet.id)).toBe(1);
    await expectBalanceMatchesLedger(wallet.id);
  });

  test('carteiras diferentes processam em paralelo', async () => {
    const wallets = await Promise.all(Array.from({ length: 10 }, () => openWallet('100.00')));
    const results = await Promise.all(
      wallets.map((wallet, i) => submit(wallet, `bet-${i}`, 'BET', '40.00')),
    );

    expect(results.every((r) => r.status === 'PROCESSED')).toBe(true);
    for (const wallet of wallets) {
      expect(await balanceOf(wallet.id)).toBe('60.00');
      await expectBalanceMatchesLedger(wallet.id);
    }
  });
});

describe('Idempotência', () => {
  test('replay devolve o resultado original, com o saldo daquele momento', async () => {
    const wallet = await openWallet('100.00');
    const first = await submit(wallet, 'bet-1', 'BET', '25.00');
    await submit(wallet, 'win-1', 'WIN', '10.00'); // o saldo muda depois
    const replay = await submit(wallet, 'bet-1', 'BET', '25.00');

    expect(first.balance.amount).toBe('75.00');
    expect(replay.idempotentReplay).toBe(true);
    expect(replay.transactionId).toBe(first.transactionId);
    expect(replay.balance.amount).toBe('75.00');
  });

  test('mesma chave com payload diferente é conflito, não replay', async () => {
    const wallet = await openWallet('100.00');
    await submit(wallet, 'bet-1', 'BET', '25.00');
    await expect(submit(wallet, 'bet-1', 'BET', '30.00')).rejects.toThrow(
      IdempotencyConflictError,
    );
    expect(await balanceOf(wallet.id)).toBe('75.00');
  });
});

describe('Reversões', () => {
  test('REFUND que chega antes da BET fica pendente e é liberado quando a BET chega', async () => {
    const wallet = await openWallet('100.00');

    const refund = await submit(wallet, 'refund-1', 'REFUND', '25.00', 'bet-1');
    expect(refund.status).toBe('PENDING_REFERENCE');
    expect(await balanceOf(wallet.id)).toBe('100.00');

    const bet = await submit(wallet, 'bet-1', 'BET', '25.00');
    expect(bet.status).toBe('PROCESSED');

    const [stored] = await rows<{ status: string }>(
      `SELECT status FROM wager_transactions WHERE external_transaction_id = 'refund-1'`,
    );
    expect(stored.status).toBe('PROCESSED');
    expect(await balanceOf(wallet.id)).toBe('100.00'); // débito 25 e crédito 25
    await expectBalanceMatchesLedger(wallet.id);
  });

  test('a mesma referência não pode ser revertida duas vezes', async () => {
    const wallet = await openWallet('100.00');
    await submit(wallet, 'bet-1', 'BET', '25.00');

    const first = await submit(wallet, 'rb-1', 'ROLLBACK', '25.00', 'bet-1');
    const second = await submit(wallet, 'rb-2', 'ROLLBACK', '25.00', 'bet-1');

    expect(first.status).toBe('PROCESSED');
    expect(second.status).toBe('REJECTED');
    expect(second.failureCode).toBe(FailureCode.AlreadyReversed);
    expect(await balanceOf(wallet.id)).toBe('100.00');
    await expectBalanceMatchesLedger(wallet.id);
  });

  test('reversão que deixaria o saldo negativo é rejeitada com código próprio', async () => {
    const wallet = await openWallet('100.00');
    await submit(wallet, 'win-1', 'WIN', '50.00'); // saldo 150
    await submit(wallet, 'bet-1', 'BET', '140.00'); // saldo 10

    const rollback = await submit(wallet, 'rb-1', 'ROLLBACK', '50.00', 'win-1');

    expect(rollback.status).toBe('REJECTED');
    expect(rollback.failureCode).toBe(FailureCode.ReversalWouldOverdraw);
    expect(await balanceOf(wallet.id)).toBe('10.00');
    await expectBalanceMatchesLedger(wallet.id);
  });

  test('pendente que espera demais é rejeitada com REFERENCE_NOT_FOUND', async () => {
    const wallet = await openWallet('100.00');
    await submit(wallet, 'refund-1', 'REFUND', '25.00', 'bet-que-nunca-chega');

    const expired = await processor.expirePendingReferences(-1000); // -1000 = "vale tudo que existe agora"

    expect(expired).toBe(1);
    const [stored] = await rows<{ status: string; failure_code: string }>(
      `SELECT status, failure_code FROM wager_transactions WHERE external_transaction_id = 'refund-1'`,
    );
    expect(stored.status).toBe('REJECTED');
    expect(stored.failure_code).toBe(FailureCode.ReferenceNotFound);
  });
});

describe('Outras regras', () => {
  test('moeda diferente da carteira é rejeitada e não mexe no saldo', async () => {
    const wallet = await openWallet('100.00');
    const result = await submit(wallet, 'bet-1', 'BET', '10.00', undefined, 'USD');

    expect(result.status).toBe('REJECTED');
    expect(result.failureCode).toBe(FailureCode.CurrencyMismatch);
    expect(await balanceOf(wallet.id)).toBe('100.00');
  });

  test('LOSS é registrada sem mexer no saldo e sem lançamento', async () => {
    const wallet = await openWallet('100.00');
    const result = await submit(wallet, 'loss-1', 'LOSS', '25.00');

    expect(result.status).toBe('PROCESSED');
    expect(await balanceOf(wallet.id)).toBe('100.00');
    await expectBalanceMatchesLedger(wallet.id);
  });
});