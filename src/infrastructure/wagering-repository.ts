import { SqlEntityManager } from '@mikro-orm/postgresql';
import { FailureCode } from '../domain/failure-code';
import { Money } from '../domain/money';
import { Wallet } from '../domain/wallet';
import { WalletLedgerEntry } from '../domain/wallet-ledger-entry';
import {
  WagerTransaction,
  WagerTransactionKind,
  WagerTransactionStatus,
} from '../domain/wager-transaction';

interface WalletRow {
  id: string;
  player_id: string;
  currency: string;
  balance: string;
  version: number;
  created_at: Date;
  updated_at: Date;
}

interface TransactionRow {
  id: string;
  provider_id: string;
  external_transaction_id: string;
  idempotency_key: string;
  payload_hash: string;
  wallet_id: string;
  player_id: string;
  round_id: string;
  game_id: string;
  kind: string;
  amount: string;
  currency: string;
  reference_external_transaction_id: string | null;
  reference_transaction_id: string | null;
  status: string;
  failure_code: string | null;
  balance_after: string;
  created_at: Date;
  processed_at: Date | null;
}

export interface StoredTransaction {
  transaction: WagerTransaction;
  balanceAfter: Money;
}

// ::text faz o PostgreSQL devolver o dinheiro como texto exato ("25.00"), nunca como number.
const WALLET_COLUMNS = `id, player_id, currency, balance::text AS balance, version, created_at, updated_at`;

const TRANSACTION_COLUMNS = `id, provider_id, external_transaction_id, idempotency_key, payload_hash,
  wallet_id, player_id, round_id, game_id, kind, amount::text AS amount, currency,
  reference_external_transaction_id, reference_transaction_id, status, failure_code,
  balance_after::text AS balance_after, created_at, processed_at`;

async function query<T>(em: SqlEntityManager, sql: string, params: unknown[] = []): Promise<T[]> {
  return (await em.execute(sql, params)) as unknown as T[];
}

function toWallet(row: WalletRow): Wallet {
  return Wallet.rehydrate({
    id: row.id,
    playerId: row.player_id,
    currency: row.currency,
    balance: Money.from({ amount: row.balance, currency: row.currency }),
    version: row.version,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  });
}

function toStored(row: TransactionRow): StoredTransaction {
  const transaction = WagerTransaction.rehydrate({
    id: row.id,
    providerId: row.provider_id,
    externalTransactionId: row.external_transaction_id,
    idempotencyKey: row.idempotency_key,
    payloadHash: row.payload_hash,
    walletId: row.wallet_id,
    playerId: row.player_id,
    roundId: row.round_id,
    gameId: row.game_id,
    kind: row.kind as WagerTransactionKind,
    money: Money.from({ amount: row.amount, currency: row.currency }),
    referenceExternalTransactionId: row.reference_external_transaction_id ?? undefined,
    referenceTransactionId: row.reference_transaction_id ?? undefined,
    status: row.status as WagerTransactionStatus,
    failureCode: (row.failure_code ?? undefined) as FailureCode | undefined,
    createdAt: row.created_at,
    processedAt: row.processed_at ?? undefined,
  });
  return {
    transaction,
    balanceAfter: Money.from({ amount: row.balance_after, currency: row.currency }),
  };
}

// ---------- Carteiras ----------

// Lê a carteira e TRAVA a linha até o fim da transação (outros esperam na fila).
export async function lockWallet(em: SqlEntityManager, walletId: string): Promise<Wallet | undefined> {
  const rows = await query<WalletRow>(
    em,
    `SELECT ${WALLET_COLUMNS} FROM wallets WHERE id = ? FOR UPDATE`,
    [walletId],
  );
  return rows[0] ? toWallet(rows[0]) : undefined;
}

// Devolve false se já existe carteira desse jogador nessa moeda.
export async function insertWallet(em: SqlEntityManager, wallet: Wallet): Promise<boolean> {
  const rows = await query<{ id: string }>(
    em,
    `INSERT INTO wallets (id, player_id, currency, balance, version, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (player_id, currency) DO NOTHING
     RETURNING id`,
    [
      wallet.id,
      wallet.playerId,
      wallet.currency,
      wallet.balance.toJSON().amount,
      wallet.version,
      wallet.createdAt,
      wallet.updatedAt,
    ],
  );
  return rows.length > 0;
}

export async function updateWalletBalance(em: SqlEntityManager, wallet: Wallet): Promise<void> {
  await em.execute(`UPDATE wallets SET balance = ?, version = ?, updated_at = ? WHERE id = ?`, [
    wallet.balance.toJSON().amount,
    wallet.version,
    wallet.updatedAt,
    wallet.id,
  ]);
}

// ---------- Transações ----------

// Procura por chave de idempotência OU pelo par (provedor, id externo).
export async function findStoredByKeys(
  em: SqlEntityManager,
  idempotencyKey: string,
  providerId: string,
  externalTransactionId: string,
): Promise<StoredTransaction[]> {
  const rows = await query<TransactionRow>(
    em,
    `SELECT ${TRANSACTION_COLUMNS} FROM wager_transactions
     WHERE idempotency_key = ? OR (provider_id = ? AND external_transaction_id = ?)`,
    [idempotencyKey, providerId, externalTransactionId],
  );
  return rows.map(toStored);
}

export async function findByProviderAndExternalId(
  em: SqlEntityManager,
  providerId: string,
  externalTransactionId: string,
): Promise<StoredTransaction | undefined> {
  const rows = await query<TransactionRow>(
    em,
    `SELECT ${TRANSACTION_COLUMNS} FROM wager_transactions
     WHERE provider_id = ? AND external_transaction_id = ?`,
    [providerId, externalTransactionId],
  );
  return rows[0] ? toStored(rows[0]) : undefined;
}

export async function insertTransaction(
  em: SqlEntityManager,
  tx: WagerTransaction,
  balanceAfter: Money,
): Promise<void> {
  await em.execute(
    `INSERT INTO wager_transactions (
       id, provider_id, external_transaction_id, idempotency_key, payload_hash,
       wallet_id, player_id, round_id, game_id, kind, amount, currency,
       reference_external_transaction_id, reference_transaction_id, status, failure_code,
       balance_after, created_at, processed_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      tx.id,
      tx.providerId,
      tx.externalTransactionId,
      tx.idempotencyKey,
      tx.payloadHash,
      tx.walletId,
      tx.playerId,
      tx.roundId,
      tx.gameId,
      tx.kind,
      tx.money.toJSON().amount,
      tx.money.currency,
      tx.referenceExternalTransactionId ?? null,
      tx.referenceTransactionId ?? null,
      tx.status,
      tx.failureCode ?? null,
      balanceAfter.toJSON().amount,
      tx.createdAt,
      tx.processedAt ?? null,
    ],
  );
}

export async function updateTransaction(
  em: SqlEntityManager,
  tx: WagerTransaction,
  balanceAfter: Money,
): Promise<void> {
  await em.execute(
    `UPDATE wager_transactions
     SET status = ?, failure_code = ?, reference_transaction_id = ?, balance_after = ?, processed_at = ?
     WHERE id = ?`,
    [
      tx.status,
      tx.failureCode ?? null,
      tx.referenceTransactionId ?? null,
      balanceAfter.toJSON().amount,
      tx.processedAt ?? null,
      tx.id,
    ],
  );
}

// Já existe um REFUND/ROLLBACK processado revertendo esta mesma referência?
export async function hasProcessedReversal(
  em: SqlEntityManager,
  referenceTransactionId: string,
  kind: WagerTransactionKind,
  excludeTransactionId: string,
): Promise<boolean> {
  const rows = await query<{ found: number }>(
    em,
    `SELECT 1 AS found FROM wager_transactions
     WHERE reference_transaction_id = ? AND kind = ? AND status = 'PROCESSED' AND id <> ?
     LIMIT 1`,
    [referenceTransactionId, kind, excludeTransactionId],
  );
  return rows.length > 0;
}

// Transações que estavam esperando por esta referência (e trava as linhas).
export async function lockPendingByReference(
  em: SqlEntityManager,
  providerId: string,
  walletId: string,
  referenceExternalTransactionId: string,
): Promise<StoredTransaction[]> {
  const rows = await query<TransactionRow>(
    em,
    `SELECT ${TRANSACTION_COLUMNS} FROM wager_transactions
     WHERE provider_id = ? AND wallet_id = ? AND reference_external_transaction_id = ?
       AND status = 'PENDING_REFERENCE'
     ORDER BY created_at, id
     FOR UPDATE`,
    [providerId, walletId, referenceExternalTransactionId],
  );
  return rows.map(toStored);
}

// Pendentes antigas demais. SKIP LOCKED: se outro processo já pegou a linha, pula.
export async function lockExpiredPending(
  em: SqlEntityManager,
  createdBefore: Date,
  limit: number,
): Promise<StoredTransaction[]> {
  const rows = await query<TransactionRow>(
    em,
    `SELECT ${TRANSACTION_COLUMNS} FROM wager_transactions
     WHERE status = 'PENDING_REFERENCE' AND created_at < ?
     ORDER BY created_at
     LIMIT ?
     FOR UPDATE SKIP LOCKED`,
    [createdBefore, limit],
  );
  return rows.map(toStored);
}

// ---------- Extrato ----------

export async function insertLedgerEntry(em: SqlEntityManager, entry: WalletLedgerEntry): Promise<void> {
  await em.execute(
    `INSERT INTO wallet_ledger_entries (
       id, wallet_id, transaction_id, direction, amount, balance_before, balance_after, created_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      entry.id,
      entry.walletId,
      entry.transactionId,
      entry.direction,
      entry.money.toJSON().amount,
      entry.balanceBefore.toJSON().amount,
      entry.balanceAfter.toJSON().amount,
      entry.createdAt,
    ],
  );
}