import { Migration } from '@mikro-orm/migrations';

export class Migration20261127000000 extends Migration {
  async up(): Promise<void> {
    // ---------- CARTEIRAS ----------
    this.addSql(`
      CREATE TABLE wallets (
        id          uuid PRIMARY KEY,
        player_id   text NOT NULL,
        currency    text NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
        balance     numeric(20,2) NOT NULL CHECK (balance >= 0),
        version     integer NOT NULL CHECK (version >= 1),
        created_at  timestamptz NOT NULL DEFAULT now(),
        updated_at  timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT wallets_player_currency_uq UNIQUE (player_id, currency)
      );
    `);

    // ---------- TRANSAÇÕES ----------
    this.addSql(`
      CREATE TABLE wager_transactions (
        id                                 uuid PRIMARY KEY,
        provider_id                        text NOT NULL,
        external_transaction_id            text NOT NULL,
        idempotency_key                    text NOT NULL,
        payload_hash                       text NOT NULL,
        wallet_id                          uuid NOT NULL REFERENCES wallets(id),
        player_id                          text NOT NULL,
        round_id                           text NOT NULL,
        game_id                            text NOT NULL,
        kind                               text NOT NULL
          CHECK (kind IN ('OPENING','BET','WIN','LOSS','REFUND','ROLLBACK')),
        amount                             numeric(20,2) NOT NULL CHECK (amount > 0),
        currency                           text NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
        reference_external_transaction_id  text,
        reference_transaction_id           uuid REFERENCES wager_transactions(id),
        status                             text NOT NULL
          CHECK (status IN ('PENDING','PENDING_REFERENCE','PROCESSED','REJECTED','FAILED')),
        failure_code                       text,
          balance_after                      numeric(20,2) NOT NULL CHECK (balance_after >= 0),
        created_at                         timestamptz NOT NULL DEFAULT now(),
        processed_at                       timestamptz,

        CONSTRAINT wager_tx_idempotency_uq UNIQUE (idempotency_key),
        CONSTRAINT wager_tx_provider_external_uq UNIQUE (provider_id, external_transaction_id),

        -- REFUND e ROLLBACK exigem referência; os outros tipos não têm
        CONSTRAINT wager_tx_reference_required_ck CHECK (
          (kind IN ('REFUND','ROLLBACK')) = (reference_external_transaction_id IS NOT NULL)
        ),
        -- rejeitada ou falha sempre carrega um código de falha
        CONSTRAINT wager_tx_failure_code_ck CHECK (
          status NOT IN ('REJECTED','FAILED') OR failure_code IS NOT NULL
        )
      );
    `);

    // Uma referência só pode ser revertida UMA vez por tipo de operação
    this.addSql(`
      CREATE UNIQUE INDEX wager_tx_single_reversal_uq
        ON wager_transactions (reference_transaction_id, kind)
        WHERE status = 'PROCESSED' AND kind IN ('REFUND','ROLLBACK');
    `);

    // Para o worker que reprocessa referências pendentes
    this.addSql(`
      CREATE INDEX wager_tx_pending_reference_idx
        ON wager_transactions (created_at)
        WHERE status = 'PENDING_REFERENCE';
    `);

    // ---------- EXTRATO (LEDGER) ----------
    this.addSql(`
      CREATE TABLE wallet_ledger_entries (
        id              uuid PRIMARY KEY,
          seq             bigint GENERATED ALWAYS AS IDENTITY,
        wallet_id       uuid NOT NULL REFERENCES wallets(id),
        transaction_id  uuid NOT NULL REFERENCES wager_transactions(id),
        direction       text NOT NULL CHECK (direction IN ('DEBIT','CREDIT')),
        amount          numeric(20,2) NOT NULL CHECK (amount > 0),
        balance_before  numeric(20,2) NOT NULL CHECK (balance_before >= 0),
        balance_after   numeric(20,2) NOT NULL CHECK (balance_after >= 0),
        created_at      timestamptz NOT NULL DEFAULT now(),

        -- no máximo uma linha por transação e carteira
        CONSTRAINT ledger_tx_wallet_uq UNIQUE (transaction_id, wallet_id),

        -- a conta tem que fechar
        CONSTRAINT ledger_arithmetic_ck CHECK (
          (direction = 'CREDIT' AND balance_before + amount = balance_after)
          OR
          (direction = 'DEBIT'  AND balance_before - amount = balance_after)
        )
      );
    `);

    // Para listar o extrato de uma carteira em ordem estável (paginação)
    this.addSql(`
      CREATE INDEX ledger_wallet_order_idx
        ON wallet_ledger_entries (wallet_id, seq);
    `);

    // Extrato imutável: o banco recusa UPDATE e DELETE
    this.addSql(`
      CREATE FUNCTION forbid_ledger_changes() RETURNS trigger AS $$
      BEGIN
        RAISE EXCEPTION 'wallet_ledger_entries is immutable';
      END;
      $$ LANGUAGE plpgsql;
    `);
    this.addSql(`
      CREATE TRIGGER ledger_immutable
        BEFORE UPDATE OR DELETE ON wallet_ledger_entries
        FOR EACH ROW EXECUTE FUNCTION forbid_ledger_changes();
    `);
  }

  async down(): Promise<void> {
    this.addSql(`DROP TRIGGER IF EXISTS ledger_immutable ON wallet_ledger_entries;`);
    this.addSql(`DROP FUNCTION IF EXISTS forbid_ledger_changes();`);
    this.addSql(`DROP TABLE IF EXISTS wallet_ledger_entries;`);
    this.addSql(`DROP TABLE IF EXISTS wager_transactions;`);
    this.addSql(`DROP TABLE IF EXISTS wallets;`);
  }
}