// Log estruturado (uma linha JSON por evento). Nunca registre valores financeiros completos aqui.
export function logEvent(
  level: 'info' | 'warn' | 'error',
  event: string,
  fields: Record<string, unknown> = {},
): void {
  process.stdout.write(
    JSON.stringify({ level, time: new Date().toISOString(), event, ...fields }) + '\n',
  );
}