import { DomainError, InvalidMoneyError, Money } from './money';
import { LedgerDirection, WalletLedgerEntry } from './wallet-ledger-entry';

export class InsufficientFundsError extends DomainError {}

export interface WalletState {
  id: string;
  playerId: string;
  currency: string;
  balance: Money;
  version: number;
  createdAt: Date;
  updatedAt: Date;
}

export class Wallet {
  private constructor(
    public readonly id: string,
    public readonly playerId: string,
    public readonly currency: string,
    private _balance: Money,
    private _version: number,
    public readonly createdAt: Date,
    private _updatedAt: Date,
  ) {}

  // Cria uma carteira nova. A version começa em 1.
  static open(props: { id: string; playerId: string; initialBalance: Money }): Wallet {
    if (props.initialBalance.isNegative()) {
      throw new InvalidMoneyError('Initial balance cannot be negative');
    }
    const now = new Date();
    return new Wallet(
      props.id,
      props.playerId,
      props.initialBalance.currency,
      props.initialBalance,
      1,
      now,
      now,
    );
  }

  // Reconstrói a carteira lida do banco.
  static rehydrate(state: WalletState): Wallet {
    return new Wallet(
      state.id,
      state.playerId,
      state.currency,
      state.balance,
      state.version,
      state.createdAt,
      state.updatedAt,
    );
  }

  get balance(): Money {
    return this._balance;
  }
  get version(): number {
    return this._version;
  }
  get updatedAt(): Date {
    return this._updatedAt;
  }

  // Tira dinheiro. Devolve a linha de extrato correspondente.
  debit(money: Money, transactionId: string, at: Date = new Date()): WalletLedgerEntry {
    this.assertValidAmount(money);
    if (this._balance.isLessThan(money)) {
      throw new InsufficientFundsError(
        `Balance ${this._balance.toString()} is less than ${money.toString()}`,
      );
    }
    return this.apply(LedgerDirection.Debit, money, this._balance.subtract(money), transactionId, at);
  }

  // Coloca dinheiro. Devolve a linha de extrato correspondente.
  credit(money: Money, transactionId: string, at: Date = new Date()): WalletLedgerEntry {
    this.assertValidAmount(money);
    return this.apply(LedgerDirection.Credit, money, this._balance.add(money), transactionId, at);
  }

  // Único lugar que muda saldo e version. Só é chamado depois das validações.
  private apply(
    direction: LedgerDirection,
    money: Money,
    newBalance: Money,
    transactionId: string,
    at: Date,
  ): WalletLedgerEntry {
    const balanceBefore = this._balance;
    this._balance = newBalance;
    this._version += 1;
    this._updatedAt = at;
    return WalletLedgerEntry.create({
      walletId: this.id,
      transactionId,
      direction,
      money,
      balanceBefore,
      balanceAfter: newBalance,
      createdAt: at,
    });
  }

  private assertValidAmount(money: Money): void {
    if (money.currency !== this.currency) {
      throw new DomainError(`Wallet currency is ${this.currency}, got ${money.currency}`);
    }
    if (!money.isPositive()) {
      throw new InvalidMoneyError('Amount must be greater than zero');
    }
  }
}