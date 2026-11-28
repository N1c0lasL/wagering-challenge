import { SqlEntityManager } from '@mikro-orm/postgresql';
import { InvalidPayloadError, TransactionNotFoundError, WalletNotFoundError } from './errors';

export interface MoneyView {
  amount: string;
  currency: string;
}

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
  wallet_id: string;
  player_id: string;
  round_id: string;
  game_id: string;
  kind: string;
  amount: string;
  currency: string;
  reference_external_transaction_id: string | null;
  status: string;
  failure_code: string | null;
  balance_after: string;
  created_at: Date;
  processed_at: Date | null;
}

interface LedgerRow {
  seq: string;
  id: string;
  transaction_id: string;
  direction: string;
  amount: string;
  balance_before: string;
  balance_after: string;
  created_at: Date;
}

interface ReconciliationRow {
  currency: string;
  stored: string;
  calculated: string;
  difference: string;
  consistent: boolean;
  checked: number;
}

const TRANSACTION_SELECT = `SELECT id, provider_id, external_transaction_id, wallet_id, player_id, round_id,
  game_id, kind, amount::text AS amount, currency, reference_external_transaction_id, status,
  failure_code, balance_after::text AS balance_after, created_at, processed_at
  FROM wager_transactions`;

function encodeCursor(seq: string): string {
  return Buffer.from(JSON.stringify({ seq })).toString('base64url');
}

function decodeCursor(cursor: string): string {
  try {
    const parsed = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) as { seq?: unknown };
    if (typeof parsed.seq === 'string' && /^\d+$/.test(parsed.seq)) return parsed.seq;
  } catch {
    // cai no erro abaixo
  }
  throw new InvalidPayloadError('Invalid cursor');
}

function toTransactionView(row: TransactionRow) {
  return {
    id: row.id,
    providerId: row.provider_id,
    externalTransactionId: row.external_transaction_id,
    walletId: row.wallet_id,
    playerId: row.player_id,
    roundId: row.round_id,
    gameId: row.game_id,
    kind: row.kind,
    money: { amount: row.amount, currency: row.currency },
    referenceExternalTransactionId: row.reference_external_transaction_id ?? undefined,
    status: row.status,
    failureCode: row.failure_code ?? undefined,
    balance: { amount: row.balance_after, currency: row.currency },
    createdAt: row.created_at,
    processedAt: row.processed_at ?? undefined,
  };
}

export class WageringQueries {
  constructor(private readonly em: SqlEntityManager) {}

  private async rows<T>(sql: string, params: unknown[] = []): Promise<T[]> {
    return (await this.em.getConnection().execute(sql, params)) as unknown as T[];
  }

  async getWallet(walletId: string) {
    const [row] = await this.rows<WalletRow>(
      `SELECT id, player_id, currency, balance::text AS balance, version, created_at, updated_at
       FROM wallets WHERE id = ?`,
      [walletId],
    );
    if (!row) throw new WalletNotFoundError(walletId);
    return {
      id: row.id,
      playerId: row.player_id,
      balance: { amount: row.balance, currency: row.currency } as MoneyView,
      version: row.version,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  // Extrato paginado por `seq` (número gerado pelo banco, na ordem em que os lançamentos foram gravados).
  async getLedger(walletId: string, cursor: string | undefined, limit: number) {
    const wallet = await this.getWallet(walletId);
    const afterSeq = cursor ? decodeCursor(cursor) : '0';
    const found = await this.rows<LedgerRow>(
      `SELECT seq::text AS seq, id, transaction_id, direction, amount::text AS amount,
              balance_before::text AS balance_before, balance_after::text AS balance_after, created_at
       FROM wallet_ledger_entries
       WHERE wallet_id = ? AND seq > CAST(? AS bigint)
       ORDER BY seq
       LIMIT ?`,
      [walletId, afterSeq, limit + 1],
    );
    const hasMore = found.length > limit;
    const page = found.slice(0, limit);
    const currency = wallet.balance.currency;
    return {
      items: page.map((row) => ({
        id: row.id,
        transactionId: row.transaction_id,
        direction: row.direction,
        money: { amount: row.amount, currency },
        balanceBefore: { amount: row.balance_before, currency },
        balanceAfter: { amount: row.balance_after, currency },
        createdAt: row.created_at,
      })),
      nextCursor: hasMore ? encodeCursor(page[page.length - 1].seq) : null,
    };
  }

  async getTransactionById(transactionId: string) {
    const [row] = await this.rows<TransactionRow>(`${TRANSACTION_SELECT} WHERE id = ?`, [transactionId]);
    if (!row) throw new TransactionNotFoundError(transactionId);
    return toTransactionView(row);
  }

  async getTransactionByExternalId(providerId: string, externalTransactionId: string) {
    const [row] = await this.rows<TransactionRow>(
      `${TRANSACTION_SELECT} WHERE provider_id = ? AND external_transaction_id = ?`,
      [providerId, externalTransactionId],
    );
    if (!row) throw new TransactionNotFoundError(`${providerId}/${externalTransactionId}`);
    return toTransactionView(row);
  }

  // Compara o saldo guardado com o saldo recalculado pelo extrato, em UMA consulta
  // (um retrato consistente do banco). Não corrige nada.
  async reconcile(walletId: string) {
    const [row] = await this.rows<ReconciliationRow>(
      `SELECT w.currency,
              w.balance::text AS stored,
              COALESCE(SUM(CASE WHEN l.direction = 'CREDIT' THEN l.amount ELSE -l.amount END), 0.00)::text AS calculated,
              (w.balance - COALESCE(SUM(CASE WHEN l.direction = 'CREDIT' THEN l.amount ELSE -l.amount END), 0.00))::text AS difference,
              (w.balance = COALESCE(SUM(CASE WHEN l.direction = 'CREDIT' THEN l.amount ELSE -l.amount END), 0.00)) AS consistent,
              count(l.id)::int AS checked
       FROM wallets w
       LEFT JOIN wallet_ledger_entries l ON l.wallet_id = w.id
       WHERE w.id = ?
       GROUP BY w.id`,
      [walletId],
    );
    if (!row) throw new WalletNotFoundError(walletId);
    return {
      walletId,
      storedBalance: { amount: row.stored, currency: row.currency },
      calculatedBalance: { amount: row.calculated, currency: row.currency },
      difference: { amount: row.difference, currency: row.currency },
      consistent: row.consistent,
      checkedEntries: row.checked,
    };
  }
}