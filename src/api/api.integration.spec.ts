import 'reflect-metadata';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { AppModule } from '../app.module';
import type { Orm } from '../infrastructure/database';
import { ApiExceptionFilter } from './api-exception.filter';
import { ORM } from './tokens';

process.env.DATABASE_URL =
  process.env.TEST_DATABASE_URL ?? 'postgresql://wagering:wagering@localhost:5432/wagering_test';

let app: INestApplication;
let orm: Orm;
let baseUrl: string;

beforeAll(async () => {
  app = await NestFactory.create(AppModule, { logger: false });
  app.useGlobalFilters(new ApiExceptionFilter());
  await app.listen(0, '127.0.0.1');
  const address = app.getHttpServer().address() as { port: number };
  baseUrl = `http://127.0.0.1:${address.port}`;
  orm = app.get<Orm>(ORM);
  await orm.migrator.up();
});

afterAll(async () => {
  await app.close();
  await orm.close();
});

beforeEach(async () => {
  await orm.em
    .getConnection()
    .execute('TRUNCATE wallet_ledger_entries, wager_transactions, wallets');
});

// ---------- ajudantes ----------

interface Reply {
  status: number;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  body: any;
  headers: Headers;
}

async function http(
  method: string,
  path: string,
  body?: unknown,
  headers: Record<string, string> = {},
): Promise<Reply> {
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers: { 'content-type': 'application/json', ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  let parsed: unknown = text;
  try {
    parsed = JSON.parse(text);
  } catch {
    // resposta que não é JSON (ex.: /metrics)
  }
  return { status: response.status, body: parsed, headers: response.headers };
}

const money = (amount: string, currency = 'BRL') => ({ amount, currency });

async function newWallet(balance = '100.00') {
  const reply = await http('POST', '/wallets', {
    playerId: randomUUID(),
    initialBalance: money(balance),
  });
  expect(reply.status).toBe(201);
  return reply.body as { id: string; playerId: string };
}

function submit(
  wallet: { id: string; playerId: string },
  externalId: string,
  kind: string,
  amount: string,
  reference?: string,
) {
  return http(
    'POST',
    '/wagering/transactions',
    {
      providerId: 'provider-a',
      externalTransactionId: externalId,
      playerId: wallet.playerId,
      walletId: wallet.id,
      roundId: 'round-1',
      gameId: 'game-1',
      kind,
      money: money(amount),
      referenceExternalTransactionId: reference,
    },
    { 'idempotency-key': `provider-a:${externalId}` },
  );
}

// ---------- testes ----------

describe('Carteiras', () => {
  test('cria (201), consulta (200) e recusa duplicada (409)', async () => {
    const playerId = randomUUID();
    const created = await http('POST', '/wallets', { playerId, initialBalance: money('1000.00') });
    expect(created.status).toBe(201);
    expect(created.body.balance).toEqual(money('1000.00'));
    expect(created.body.version).toBe(1);

    const fetched = await http('GET', `/wallets/${created.body.id}`);
    expect(fetched.status).toBe(200);
    expect(fetched.body.balance.amount).toBe('1000.00');

    const duplicate = await http('POST', '/wallets', { playerId, initialBalance: money('5.00') });
    expect(duplicate.status).toBe(409);
    expect(duplicate.body.error.code).toBe('WALLET_ALREADY_EXISTS');
  });

  test('payload inválido é 400', async () => {
    const decimals = await http('POST', '/wallets', {
      playerId: randomUUID(),
      initialBalance: money('10.123'),
    });
    expect(decimals.status).toBe(400);
    expect(decimals.body.error.code).toBe('INVALID_PAYLOAD');

    const asNumber = await http('POST', '/wallets', {
      playerId: randomUUID(),
      initialBalance: { amount: 10, currency: 'BRL' },
    });
    expect(asNumber.status).toBe(400);

    const badId = await http('GET', '/wallets/nao-e-uuid');
    expect(badId.status).toBe(400);
  });
});

describe('Transações', () => {
  test('processa (200) e o replay devolve a mesma resposta com idempotentReplay', async () => {
    const wallet = await newWallet();
    const first = await submit(wallet, 'bet-1', 'BET', '25.00');
    expect(first.status).toBe(200);
    expect(first.body.status).toBe('PROCESSED');
    expect(first.body.balance.amount).toBe('75.00');
    expect(first.body.idempotentReplay).toBe(false);

    const replay = await submit(wallet, 'bet-1', 'BET', '25.00');
    expect(replay.status).toBe(200);
    expect(replay.body.transactionId).toBe(first.body.transactionId);
    expect(replay.body.idempotentReplay).toBe(true);
  });

  test('mesma chave com payload diferente é 409', async () => {
    const wallet = await newWallet();
    await submit(wallet, 'bet-1', 'BET', '25.00');
    const conflict = await submit(wallet, 'bet-1', 'BET', '30.00');
    expect(conflict.status).toBe(409);
    expect(conflict.body.error.code).toBe('IDEMPOTENCY_CONFLICT');
  });

  test('rejeição por regra de negócio é 422, com failureCode e providerAction', async () => {
    const wallet = await newWallet('10.00');
    const reply = await submit(wallet, 'bet-1', 'BET', '80.00');
    expect(reply.status).toBe(422);
    expect(reply.body.status).toBe('REJECTED');
    expect(reply.body.failureCode).toBe('INSUFFICIENT_FUNDS');
    expect(reply.body.providerAction).toBe('DO_NOT_RESEND');
  });

  test('referência ausente é 202 (pendente)', async () => {
    const wallet = await newWallet();
    const reply = await submit(wallet, 'refund-1', 'REFUND', '25.00', 'bet-1');
    expect(reply.status).toBe(202);
    expect(reply.body.status).toBe('PENDING_REFERENCE');
  });

  test('erros de entrada: sem Idempotency-Key, OPENING, carteira inexistente', async () => {
    const wallet = await newWallet();
    const payload = {
      providerId: 'provider-a',
      externalTransactionId: 'bet-1',
      playerId: wallet.playerId,
      walletId: wallet.id,
      roundId: 'round-1',
      gameId: 'game-1',
      kind: 'BET',
      money: money('10.00'),
    };

    const noKey = await http('POST', '/wagering/transactions', payload);
    expect(noKey.status).toBe(400);

    const opening = await submit(wallet, 'op-1', 'OPENING', '10.00');
    expect(opening.status).toBe(400);

    const missing = await http(
      'POST',
      '/wagering/transactions',
      { ...payload, walletId: randomUUID() },
      { 'idempotency-key': 'provider-a:bet-1' },
    );
    expect(missing.status).toBe(404);
    expect(missing.body.error.code).toBe('WALLET_NOT_FOUND');
  });

  test('consulta por id interno e por provedor + id externo', async () => {
    const wallet = await newWallet();
    const sent = await submit(wallet, 'bet-1', 'BET', '25.00');

    const byId = await http('GET', `/wagering/transactions/${sent.body.transactionId}`);
    expect(byId.status).toBe(200);
    expect(byId.body.status).toBe('PROCESSED');

    const byExternal = await http('GET', '/providers/provider-a/wagering/transactions/bet-1');
    expect(byExternal.status).toBe(200);
    expect(byExternal.body.id).toBe(sent.body.transactionId);

    const missing = await http('GET', `/wagering/transactions/${randomUUID()}`);
    expect(missing.status).toBe(404);
  });
});

describe('Extrato e reconciliação', () => {
  test('extrato pagina com cursor opaco, sem repetir nem perder lançamentos', async () => {
    const wallet = await newWallet('100.00');
    await submit(wallet, 'bet-1', 'BET', '10.00');
    await submit(wallet, 'bet-2', 'BET', '10.00'); // 3 lançamentos: abertura + 2 débitos

    const page1 = await http('GET', `/wallets/${wallet.id}/ledger?limit=2`);
    expect(page1.status).toBe(200);
    expect(page1.body.items).toHaveLength(2);
    expect(page1.body.nextCursor).not.toBeNull();

    const page2 = await http(
      'GET',
      `/wallets/${wallet.id}/ledger?limit=2&cursor=${page1.body.nextCursor}`,
    );
    expect(page2.body.items).toHaveLength(1);
    expect(page2.body.nextCursor).toBeNull();

    const ids = [...page1.body.items, ...page2.body.items].map((item: { id: string }) => item.id);
    expect(new Set(ids).size).toBe(3);

    const badCursor = await http('GET', `/wallets/${wallet.id}/ledger?cursor=lixo`);
    expect(badCursor.status).toBe(400);
  });

  test('reconciliação de carteira consistente', async () => {
    const wallet = await newWallet('100.00');
    await submit(wallet, 'bet-1', 'BET', '25.00');

    const reply = await http('POST', `/wallets/${wallet.id}/reconciliation`);
    expect(reply.status).toBe(200);
    expect(reply.body.consistent).toBe(true);
    expect(reply.body.storedBalance.amount).toBe('75.00');
    expect(reply.body.calculatedBalance.amount).toBe('75.00');
    expect(reply.body.difference.amount).toBe('0.00');
    expect(reply.body.checkedEntries).toBe(2);
  });
});

describe('Saúde e métricas', () => {
  test('live, ready e metrics respondem', async () => {
    expect((await http('GET', '/health/live')).status).toBe(200);

    const ready = await http('GET', '/health/ready');
    expect(ready.status).toBe(200);
    expect(ready.body.checks.postgres).toBe('up');

    const wallet = await newWallet();
    await submit(wallet, 'bet-1', 'BET', '10.00');
    const metrics = await http('GET', '/metrics');
    expect(metrics.status).toBe(200);
    expect(String(metrics.body)).toContain('wager_transactions_total');
  });
});