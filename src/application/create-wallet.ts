import { randomUUID } from 'node:crypto';
import { SqlEntityManager } from '@mikro-orm/postgresql';
import { Money, MoneyProps } from '../domain/money';
import { Wallet } from '../domain/wallet';
import { WagerTransaction } from '../domain/wager-transaction';
import { LedgerDirection, WalletLedgerEntry } from '../domain/wallet-ledger-entry';
import { insertLedgerEntry, insertTransaction, insertWallet } from '../infrastructure/wagering-repository';
import { WalletAlreadyExistsError } from './errors';

export interface CreateWalletCommand {
  playerId: string;
  initialBalance: MoneyProps;
}

export interface CreateWalletResult {
  id: string;
  playerId: string;
  balance: MoneyProps;
  version: number;
}

export class CreateWallet {
  constructor(private readonly em: SqlEntityManager) {}

  async execute(cmd: CreateWalletCommand): Promise<CreateWalletResult> {
    const initialBalance = Money.from(cmd.initialBalance);
    const wallet = Wallet.open({ id: randomUUID(), playerId: cmd.playerId, initialBalance });

    // Carteira, transação OPENING e lançamento no extrato: tudo na mesma transação SQL.
    await this.em.transactional(async (em) => {
      const inserted = await insertWallet(em, wallet);
      if (!inserted) {
        throw new WalletAlreadyExistsError(`Wallet already exists for ${cmd.playerId}`);
      }
      if (initialBalance.isPositive()) {
        const opening = WagerTransaction.createOpening({
          walletId: wallet.id,
          playerId: wallet.playerId,
          money: initialBalance,
        });
        opening.markProcessed(undefined, wallet.createdAt);
        await insertTransaction(em, opening, initialBalance);
        await insertLedgerEntry(
          em,
          WalletLedgerEntry.create({
            walletId: wallet.id,
            transactionId: opening.id,
            direction: LedgerDirection.Credit,
            money: initialBalance,
            balanceBefore: Money.zero(wallet.currency),
            balanceAfter: initialBalance,
            createdAt: wallet.createdAt,
          }),
        );
      }
    });

    return {
      id: wallet.id,
      playerId: wallet.playerId,
      balance: wallet.balance.toJSON(),
      version: wallet.version,
    };
  }
}