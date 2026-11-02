// Backend wire contract v1 (docs/backend-contract.md). Money and ids are decimal strings.
// Season `number` is a small JSON integer or null, not a money amount.
export type Amount = { atoms: string; scale: number; unit: string };

export type SeasonStatus = "open" | "closed" | "halted" | "pending" | "none";
export type WireSeason = {
  id: string;
  starts_at: string;
  ends_at: string;
  status: SeasonStatus;
  /** Public label. Null is the beta season. Requests still use `id`. */
  number?: number | null;
};
/** Visible season name. Null is Beta. An omitted number falls back to the identity id. */
export function seasonLabel(s: { id: string; number?: number | null }) {
  if (s.number === null) return "Beta";
  return `Season ${s.number ?? s.id}`;
}
/** Label a season id from get_seasons when the row itself has no display number. */
export function seasonLabelFor(
  id: string,
  seasons: { id: string; number?: number | null }[],
  number?: number | null,
) {
  if (number !== undefined) return seasonLabel({ id, number });
  return seasonLabel(seasons.find((s) => s.id === id) ?? { id });
}
export type WireTicker = {
  id: string;
  symbol: string;
  name: string;
  pool_cash: string;
  pool_coins: string;
  price_e8: string;
  max_trade_cash: string;
  seed_cash: string;
  seed_coins: string;
  change_bps: string;
  /** Set while player trading on this coin is paused after a fast price move. */
  paused_until?: string | null;
};
export type WirePlayer = {
  username: string;
  display_name: string;
  in_season: boolean;
  cash: string | null;
  start_cash: string | null;
  net_worth: string | null;
  pct_return_bps: string | null;
  rank: string | null;
  last_receipt_id: string | null;
};
export type WireHolding = {
  ticker_id: string;
  coins: string;
  liquidation_value: string;
  /** Set while this holding is inside the sell cooldown after a buy. */
  sellable_at?: string | null;
};
export type WireStanding = {
  trades?: string;
  rank: string;
  username: string;
  pct_return_bps: string;
  is_you: boolean;
};
export type WireSeasonSummary = {
  id: string;
  starts_at: string;
  ends_at: string;
  status: "open" | "closed";
  /** Public label from get_seasons(). Null is the beta season. */
  number?: number | null;
};
export type WireSnapshot = {
  server_time: string;
  version: string;
  season: WireSeason | null;
  rules: { fee_bps: string; min_trade_cash: string; max_trade_pct_bps: string; max_trade_floor_cash?: string };
  player: WirePlayer;
  tickers: WireTicker[];
  holdings: WireHolding[];
};
export type SnapshotResponse = {
  snapshot: WireSnapshot;
  leaderboard: WireStanding[];
  seasons: WireSeasonSummary[];
};

export type Side = "buy" | "sell";
export type Intent = {
  tickerId: string;
  side: Side;
  amount: string;
  minOut?: string;
};
export type WireQuote = {
  ok: boolean;
  code: string;
  season_id?: string;
  ticker_id?: string;
  side?: Side;
  amount?: string;
  gross_cash?: string;
  fee?: string;
  net_cash?: string;
  coins?: string;
  min_cash?: string;
  max_cash?: string;
  pool_cash?: string;
  pool_coins?: string;
  quoted_at?: string;
  paused_until?: string;
  sellable_at?: string;
};
export type WireExecution = {
  receipt_id: string;
  season_id: string;
  ticker_id: string;
  side: Side;
  gross_cash: string;
  fee: string;
  net_cash: string;
  coins: string;
  wallet_cash: string;
  holding_coins: string;
  pool_cash: string;
  pool_coins: string;
  executed_at: string;
};
export type WireTrade = {
  receipt_id: string;
  ticker_id: string;
  side: Side;
  gross_cash: string;
  fee: string;
  net_cash: string;
  coins: string;
  executed_at: string;
};

// GET /api/xtal/profile — own data only. rank/pct_return_bps are null when not ranked this season.
export type WireProfileSeason = {
  id: string;
  starts_at: string;
  ends_at: string;
  status: SeasonStatus;
  /** Present only when the profile payload includes the display number. */
  number?: number | null;
};
export type WirePastResult = {
  season_id: string;
  starts_at: string;
  ends_at: string;
  rank: string;
  pct_return_bps: string;
  players: string;
};
export type WireProfile = {
  username: string;
  current: {
    season: WireProfileSeason | null;
    ranked: boolean;
    rank: string | null;
    pct_return_bps: string | null;
    players: string;
  };
  history: WirePastResult[];
};
export type ProfileResponse = { profile: WireProfile };

// GET /api/xtal/market?since=VERSION. Unchanged polls carry only version, changed and season.
export type WireMarket = {
  version: string;
  changed: boolean;
  season: { id: string; status: SeasonStatus; number?: number | null } | null;
  pools?: { ticker_id: string; cash: string; coins: string; paused_until?: string | null }[];
  ticks?: WireTick[];
  ticks_truncated?: boolean;
  server_time?: string;
  poll_ms?: number;
  regime?: "active" | "after_hours" | "quiet";
  catchup?: WireCatchup | null;
  me?: { cash: string; holdings: { ticker_id: string; coins: string; sellable_at?: string | null }[]; last_receipt_id: string | null } | null;
};
export type WireCatchup = { step_no: string; moves: { ticker_id: string; bps: number }[] };
export type WireChartPoint = { t: string; version: string; price_e8: string; catchup?: boolean };
export type WireChart = {
  ticker_id: string; minutes: number; bucket_seconds: number; from: string; to: string;
  market_version: string; points: WireChartPoint[];
};
export type WireTick = {
  version: string;
  ticker_id?: string;
  cash: string;
  coins: string;
  at: string;
  catchup?: boolean;
};
