// Proposed wire contract. Backend agreement is pending; all amounts are integer strings.
export type Amount = { atoms: string; scale: number; unit: string };
export type Ticker = { id: string; symbol: string; name: string; description: string; mark: string; price: Amount; change: string; status: 'open' | 'halted' | 'unavailable'; coinScale: number };
export type Standing = { rank: number; username: string; returnPercent: string; netWorth: Amount; isYou?: boolean };
export type Snapshot = {
 season: { id: string; label: string; startsAt: string; endsAt: string; status: 'open' | 'closed' | 'halted' };
 player: { username: string; cash: Amount; netWorth: Amount; returnPercent: string; rank: number };
 tickers: Ticker[]; holdings: { tickerId: string; quantity: Amount; liquidationValue: Amount }[];
 leaderboard: Standing[]; history: { id: string; label: string; leaderboard: Standing[] }[];
};
export type Intent = { tickerId: string; side: 'buy' | 'sell'; amount: string };
export type Quote = { seasonId: string; tickerId: string; side: 'buy' | 'sell'; amount: string; expiresAt: string; gross: Amount; fee: Amount; net: Amount; coins: Amount };
export type Execution = { receiptId: string; cash: Amount; coins: Amount; fee: Amount; side: 'buy' | 'sell' };
