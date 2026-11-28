import { SqlEntityManager } from '@mikro-orm/postgresql';
import { FailureCode } from '../domain/failure-code';
import { DomainError, Money, MoneyProps } from '../domain/money';
import { computePayloadHash } from '../domain/payload-hash';
import { InsufficientFundsError, Wallet } from '../domain/wallet';
import { LedgerDirection, WalletLedgerEntry } from '../domain/wallet-ledger-entry';
import {
  WagerTransaction,
  WagerTransactionKind as Kind,
  WagerTransactionStatus as Status,
} from '../domain/wager-transaction';
import {
  findByProviderAndExternalId,
  findStoredByKeys,
  hasProcessedReversal,
  insertLedgerEntry,
  insertTransaction,
  lockExpiredPending,
  lockPendingByReference,
  lockWallet,
  StoredTransaction,
  updateTransaction,
  updateWalletBalance,
} from '../infrastructure/wagering-repository';
import { IdempotencyConflictError, WalletNotFoundError } from './errors';

export interface ProcessWagerCommand {
  idempotencyKey: string;
  providerId: string;
  externalTransactionId: string;
  playerId: string;
  walletId: string;
  roundId: string;
  gameId: string;
  kind: string;
  money: MoneyProps;
  referenceExternalTransactionId?: string;
}

export interface ProcessWagerResult {
  transactionId: string;
  status: Status;
  balance: MoneyProps;
  failureCode?: FailureCode;
  idempotentReplay: boolean;
}

const SUBMITTABLE_KINDS: string[] = [Kind.Bet, Kind.Win, Kind.Loss, Kind.Refund, Kind.Rollback];

function parseKind(value: string): Kind {
  if (!SUBMITTABLE_KINDS.includes(value)) {
    throw new DomainError(`Invalid kind: ${value}`);
  }
  return value as Kind;
}

// Só estes tipos podem ser referenciados por um REFUND/ROLLBACK.
function canBeReferenced(kind: Kind): boolean {
  return kind === Kind.Bet || kind === Kind.Win || kind === Kind.Refund;
}

function toResult(tx: WagerTransaction, balance: Money, idempotentReplay: boolean): ProcessWagerResult {
  return {
    transactionId: tx.id,
    status: tx.status,
    balance: balance.toJSON(),
    failureCode: tx.failureCode,
    idempotentReplay,
  };
}

export class ProcessWagerTransaction {
  constructor(private readonly em: SqlEntityManager) {}

  async execute(cmd: ProcessWagerCommand): Promise<ProcessWagerResult> {
    // 1) Validações que não precisam do banco (lançam erro de domínio se algo estiver errado).
    const kind = parseKind(cmd.kind);
    const money = Money.from(cmd.money);
    const payloadHash = computePayloadHash({
      providerId: cmd.providerId,
      externalTransactionId: cmd.externalTransactionId,
      playerId: cmd.playerId,
      walletId: cmd.walletId,
      roundId: cmd.roundId,
      gameId: cmd.gameId,
      kind,
      money,
      referenceExternalTransactionId: cmd.referenceExternalTransactionId,
    });
    const transaction = WagerTransaction.create({
      providerId: cmd.providerId,
      externalTransactionId: cmd.externalTransactionId,
      idempotencyKey: cmd.idempotencyKey,
      payloadHash,
      walletId: cmd.walletId,
      playerId: cmd.playerId,
      roundId: cmd.roundId,
      gameId: cmd.gameId,
      kind,
      money,
      referenceExternalTransactionId: cmd.referenceExternalTransactionId,
    });

    // 2) Tudo abaixo acontece em UMA transação SQL: ou grava tudo, ou nada.
    return this.em.transactional(async (em) => {
      // 2a) Trava a carteira. Quem chegar depois espera aqui até esta transação terminar.
      const wallet = await lockWallet(em, cmd.walletId);
      if (!wallet) throw new WalletNotFoundError(cmd.walletId);

      // 2b) Idempotência, DEPOIS do lock: duplicatas simultâneas ficam em fila e
      //     a segunda já enxerga a transação gravada pela primeira.
      const stored = await findStoredByKeys(
        em,
        cmd.idempotencyKey,
        cmd.providerId,
        cmd.externalTransactionId,
      );
      if (stored.length > 0) {
        return this.replay(stored, cmd.idempotencyKey, payloadHash);
      }

      // 2c) Aplica as regras de negócio.
      const startVersion = wallet.version;
      const entry = await applyRules(em, wallet, transaction);
      const balanceObserved = wallet.balance;

      // 2d) Grava: transação, extrato e (no fim) o saldo.
      await insertTransaction(em, transaction, balanceObserved);
      if (entry) await insertLedgerEntry(em, entry);

      // 2e) Se esta transação for uma referência esperada por REFUND/ROLLBACK, libera as pendentes.
      if (transaction.status === Status.Processed && canBeReferenced(transaction.kind)) {
        await releasePending(em, wallet, transaction);
      }

      if (wallet.version !== startVersion) await updateWalletBalance(em, wallet);

      return toResult(transaction, balanceObserved, false);
    });
  }

  // Rejeita as pendentes que esperaram mais do que o limite (TTL).
  async expirePendingReferences(maxAgeMs: number): Promise<number> {
    const createdBefore = new Date(Date.now() - maxAgeMs);
    return this.em.transactional(async (em) => {
      const expired = await lockExpiredPending(em, createdBefore, 100);
      for (const { transaction, balanceAfter } of expired) {
        transaction.reject(FailureCode.ReferenceNotFound);
        await updateTransaction(em, transaction, balanceAfter);
      }
      return expired.length;
    });
  }

  private replay(
    stored: StoredTransaction[],
    idempotencyKey: string,
    payloadHash: string,
  ): ProcessWagerResult {
    const first = stored[0];
    const sameRequest =
      stored.length === 1 &&
      first.transaction.idempotencyKey === idempotencyKey &&
      first.transaction.matchesPayload(payloadHash);
    if (!sameRequest) {
      throw new IdempotencyConflictError(
        `Idempotency key or external id already used with a different payload: ${idempotencyKey}`,
      );
    }
    return toResult(first.transaction, first.balanceAfter, true);
  }
}

// Decide o que acontece com a transação. Altera `wallet` e `tx` em memória e
// devolve a linha de extrato (ou undefined se o saldo não mudou).
async function applyRules(
  em: SqlEntityManager,
  wallet: Wallet,
  tx: WagerTransaction,
): Promise<WalletLedgerEntry | undefined> {
  const now = new Date();

  if (tx.playerId !== wallet.playerId) {
    tx.reject(FailureCode.WalletPlayerMismatch);
    return undefined;
  }
  if (tx.money.currency !== wallet.currency) {
    tx.reject(FailureCode.CurrencyMismatch);
    return undefined;
  }

  try {
    switch (tx.kind) {
      case Kind.Loss:
        tx.markProcessed(undefined, now);
        return undefined;
      case Kind.Bet: {
        const entry = wallet.debit(tx.money, tx.id, now);
        tx.markProcessed(undefined, now);
        return entry;
      }
      case Kind.Win: {
        const entry = wallet.credit(tx.money, tx.id, now);
        tx.markProcessed(undefined, now);
        return entry;
      }
      case Kind.Refund:
      case Kind.Rollback:
        return await applyReversal(em, wallet, tx, now);
      default:
        throw new DomainError(`Kind ${tx.kind} cannot be processed here`);
    }
  } catch (error) {
    if (error instanceof InsufficientFundsError) {
      tx.reject(FailureCode.InsufficientFunds);
      return undefined;
    }
    throw error;
  }
}

async function applyReversal(
  em: SqlEntityManager,
  wallet: Wallet,
  tx: WagerTransaction,
  now: Date,
): Promise<WalletLedgerEntry | undefined> {
  const referenceId = tx.referenceExternalTransactionId;
  if (referenceId === undefined) {
    throw new DomainError(`${tx.kind} requires a reference`);
  }

  // Referência ainda não chegou (ou ela mesma está esperando): fica pendente.
  const found = await findByProviderAndExternalId(em, tx.providerId, referenceId);
  if (!found || found.transaction.status === Status.PendingReference) {
    tx.markPendingReference();
    return undefined;
  }
  const reference = found.transaction;

  const failure = tx.checkReference(reference);
  if (failure) {
    tx.reject(failure);
    return undefined;
  }
  if (await hasProcessedReversal(em, reference.id, tx.kind, tx.id)) {
    tx.reject(FailureCode.AlreadyReversed);
    return undefined;
  }

  try {
    const direction = tx.ledgerDirectionFor(reference);
    const entry =
      direction === LedgerDirection.Credit
        ? wallet.credit(tx.money, tx.id, now)
        : wallet.debit(tx.money, tx.id, now);
    tx.markProcessed(reference.id, now);
    return entry;
  } catch (error) {
    if (error instanceof InsufficientFundsError) {
      tx.reject(FailureCode.ReversalWouldOverdraw);
      return undefined;
    }
    throw error;
  }
}

// Reprocessa REFUND/ROLLBACK que estavam esperando por `trigger`. Pode encadear
// (um ROLLBACK esperando por um REFUND que estava esperando por uma BET).
async function releasePending(
  em: SqlEntityManager,
  wallet: Wallet,
  trigger: WagerTransaction,
): Promise<void> {
  const queue: WagerTransaction[] = [trigger];
  while (queue.length > 0) {
    const current = queue.shift();
    if (!current) break;
    const waiting = await lockPendingByReference(
      em,
      current.providerId,
      wallet.id,
      current.externalTransactionId,
    );
    for (const { transaction: pending } of waiting) {
      const entry = await applyRules(em, wallet, pending);
      await updateTransaction(em, pending, wallet.balance);
      if (entry) await insertLedgerEntry(em, entry);
      if (pending.status === Status.Processed && canBeReferenced(pending.kind)) {
        queue.push(pending);
      }
    }
  }
}