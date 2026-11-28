// Códigos estáveis e legíveis por máquina. Nunca renomear um código já publicado:
// os provedores dependem deles para decidir o que fazer.
export enum FailureCode {
  // Rejeições por regra de negócio (status REJECTED)
  WalletPlayerMismatch = 'WALLET_PLAYER_MISMATCH', // a carteira pertence a outro jogador
  InsufficientFunds = 'INSUFFICIENT_FUNDS', // BET sem saldo
  ReversalWouldOverdraw = 'REVERSAL_WOULD_OVERDRAW', // reversão deixaria o saldo negativo
  ReferenceNotFound = 'REFERENCE_NOT_FOUND', // a referência nunca chegou
  ReferenceMismatch = 'REFERENCE_MISMATCH', // outro jogador, carteira, moeda ou rodada
  InvalidReferenceKind = 'INVALID_REFERENCE_KIND', // tipo de referência não permitido
  ReferenceNotProcessed = 'REFERENCE_NOT_PROCESSED', // a referência foi rejeitada ou falhou
  AlreadyReversed = 'ALREADY_REVERSED', // a referência já foi revertida
  AmountMismatch = 'AMOUNT_MISMATCH', // valor diferente do valor da referência
  CurrencyMismatch = 'CURRENCY_MISMATCH', // moeda diferente da moeda da carteira

  // Falha permanente de infraestrutura (status FAILED)
  InternalError = 'INTERNAL_ERROR',
}

// O que o provedor deve fazer ao receber cada código.
export enum ProviderAction {
  FixPayload = 'FIX_PAYLOAD', // corrigir o payload e enviar de novo
  DoNotResend = 'DO_NOT_RESEND', // resultado final, não reenviar
  ResendLater = 'RESEND_LATER', // pode funcionar mais tarde
}

export const PROVIDER_ACTION_BY_CODE: Record<FailureCode, ProviderAction> = {
  [FailureCode.WalletPlayerMismatch]: ProviderAction.FixPayload,
  [FailureCode.InsufficientFunds]: ProviderAction.DoNotResend,
  [FailureCode.ReversalWouldOverdraw]: ProviderAction.DoNotResend,
  [FailureCode.ReferenceNotFound]: ProviderAction.ResendLater, // enviar antes a referência
  [FailureCode.ReferenceMismatch]: ProviderAction.FixPayload,
  [FailureCode.InvalidReferenceKind]: ProviderAction.FixPayload,
  [FailureCode.ReferenceNotProcessed]: ProviderAction.DoNotResend,
  [FailureCode.AlreadyReversed]: ProviderAction.DoNotResend,
  [FailureCode.AmountMismatch]: ProviderAction.FixPayload,
  [FailureCode.CurrencyMismatch]: ProviderAction.FixPayload,
  [FailureCode.InternalError]: ProviderAction.ResendLater,
};