// Unknown status stays closed until the server can verify that trading is open.
export function sitePaused(data: unknown, error: unknown): boolean {
  return !!error || data !== false;
}
