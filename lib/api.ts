export class ApiError extends Error { constructor(public code: string, message: string) { super(message); } }
export async function request<T>(path: string, body?: unknown): Promise<T> {
 let response: Response;
 try { response = await fetch(`/api/xtal/${path}`, { method: body === undefined ? 'GET' : 'POST', credentials: 'same-origin', cache: 'no-store', headers: body === undefined ? undefined : {'Content-Type': 'application/json'}, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(15000) }); }
 catch { throw new ApiError('NETWORK', 'The connection was interrupted.'); }
 if (!response.ok) {
  if (response.status === 401) throw new ApiError('SESSION_EXPIRED', 'Your session has expired. Sign in again.');
  const error = await response.json().catch(() => ({}));
  throw new ApiError(error.code || 'UNAVAILABLE', messages[error.code] || 'The service is unavailable. Please try again later.');
 }
 return response.json();
}
const messages: Record<string, string> = {
 INSUFFICIENT_CASH: 'You do not have enough cash for this order.', INSUFFICIENT_HOLDINGS: 'You do not hold enough coins for this order.',
 TICKER_UNAVAILABLE: 'This ticker is unavailable for trading.', SEASON_CLOSED: 'The season has closed. Trading is unavailable.', TRADING_HALTED: 'Trading is currently halted.', MARKET_CLOSED: 'XTAL is closed during school hours.',
 SEASON_CHANGED: 'The season changed. Refresh the market before continuing.', INVALID_AMOUNT: 'The amount is outside the allowed precision or trade limits.',
};
