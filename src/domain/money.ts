import { Decimal } from 'decimal.js';

export interface MoneyProps {
  amount: string; // string decimal, ex.: "25.00"
  currency: string; // ISO-4217, ex.: "BRL"
}

export class DomainError extends Error {}
export class InvalidMoneyError extends DomainError {}
export class CurrencyMismatchError extends DomainError {}

export class Money {
  // só dígitos, com no máximo 2 casas: rejeita "", "NaN", "1e5", "-5", "1.234"
  private static readonly AMOUNT_PATTERN = /^\d+(\.\d{1,2})?$/;
  private static readonly CURRENCY_PATTERN = /^[A-Z]{3}$/;

  private constructor(
    private readonly value: Decimal,
    public readonly currency: string,
  ) {}

  static from(props: MoneyProps): Money {
    if (typeof props.amount !== 'string' || !Money.AMOUNT_PATTERN.test(props.amount)) {
      throw new InvalidMoneyError(`Invalid amount: "${props.amount}"`);
    }
    if (typeof props.currency !== 'string' || !Money.CURRENCY_PATTERN.test(props.currency)) {
      throw new InvalidMoneyError(`Invalid currency: "${props.currency}"`);
    }
    return new Money(new Decimal(props.amount), props.currency);
  }

  static zero(currency: string): Money {
    return Money.from({ amount: '0.00', currency });
  }

  add(other: Money): Money {
    this.assertSameCurrency(other);
    return new Money(this.value.plus(other.value), this.currency);
  }

  subtract(other: Money): Money {
    this.assertSameCurrency(other);
    return new Money(this.value.minus(other.value), this.currency);
  }

  negate(): Money {
    return new Money(this.value.negated(), this.currency);
  }

  isZero(): boolean {
    return this.value.isZero();
  }
  isPositive(): boolean {
    return this.value.greaterThan(0);
  }
  isNegative(): boolean {
    return this.value.lessThan(0);
  }

  isLessThan(other: Money): boolean {
    this.assertSameCurrency(other);
    return this.value.lessThan(other.value);
  }

  equals(other: Money): boolean {
    return this.currency === other.currency && this.value.equals(other.value);
  }

  toJSON(): MoneyProps {
    return { amount: this.value.toFixed(2), currency: this.currency };
  }

  toString(): string {
    return `${this.value.toFixed(2)} ${this.currency}`;
  }

  private assertSameCurrency(other: Money): void {
    if (this.currency !== other.currency) {
      throw new CurrencyMismatchError(`${this.currency} vs ${other.currency}`);
    }
  }
}