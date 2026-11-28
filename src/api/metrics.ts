import { Counter, Histogram, Registry } from 'prom-client';

export const registry = new Registry();

export const transactionsTotal = new Counter({
  name: 'wager_transactions_total',
  help: 'Transações recebidas, por status',
  labelNames: ['status'],
  registers: [registry],
});

export const duplicatesTotal = new Counter({
  name: 'wager_duplicates_total',
  help: 'Requisições repetidas detectadas (replay)',
  registers: [registry],
});

export const idempotencyConflictsTotal = new Counter({
  name: 'wager_idempotency_conflicts_total',
  help: 'Mesma chave com payload diferente',
  registers: [registry],
});

export const reconciliationDivergencesTotal = new Counter({
  name: 'wallet_reconciliation_divergences_total',
  help: 'Divergências entre saldo e extrato encontradas na reconciliação',
  registers: [registry],
});

export const processingDuration = new Histogram({
  name: 'wager_processing_duration_seconds',
  help: 'Tempo de processamento de uma transação',
  buckets: [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5],
  registers: [registry],
});