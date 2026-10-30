import type { WireSnapshot } from "./wire";
export type PortfolioObservation = { at: string; atoms: string; cash: string };
export type PortfolioSeries = { scope: string; points: PortfolioObservation[] };
/** Keep only server-supplied values, scoped to the signed-in player and season. No balance or return calculation. */
export function observePortfolio(
  previous: PortfolioSeries,
  snapshot: WireSnapshot,
): PortfolioSeries {
  const { player, season } = snapshot;
  const scope = JSON.stringify([player.username, season?.id ?? null]);
  const points = previous.scope === scope ? previous.points : [];
  if (!player.in_season || player.net_worth === null || player.cash === null)
    return { scope, points: [] };
  const observation = {
    at: snapshot.server_time,
    atoms: player.net_worth,
    cash: player.cash,
  };
  const last = points.at(-1);
  if (last && Date.parse(last.at) >= Date.parse(observation.at))
    return previous.scope === scope ? previous : { scope, points };
  return { scope, points: [...points, observation].slice(-1500) };
}

export function portfolioHistoryKey(
  scope: string,
  namespace: "account" | "review" = "account",
): string {
  return `xtal:portfolio-history:v1:${namespace}:${encodeURIComponent(scope)}`;
}
export function readPortfolioSeries(
  raw: string | null,
  scope: string,
): PortfolioSeries {
  const empty = { scope, points: [] };
  if (!raw || raw.length > 400000) return empty;
  try {
    const data = JSON.parse(raw);
    if (
      data.v !== 1 ||
      data.scope !== scope ||
      !Array.isArray(data.points) ||
      data.points.length > 1500
    )
      return empty;
    let prior = -Infinity;
    for (const point of data.points) {
      if (
        !point ||
        typeof point.at !== "string" ||
        !Number.isFinite(Date.parse(point.at)) ||
        Date.parse(point.at) <= prior
      )
        return empty;
      for (const name of ["atoms", "cash"])
        if (
          typeof point[name] !== "string" ||
          !/^\d{1,19}$/.test(point[name]) ||
          BigInt(point[name]) > 9223372036854775807n
        )
          return empty;
      prior = Date.parse(point.at);
    }
    return {
      scope,
      points: data.points.map((p: PortfolioObservation) => ({
        at: p.at,
        atoms: p.atoms,
        cash: p.cash,
      })),
    };
  } catch {
    return empty;
  }
}

/** Remove only this account/season history, leaving other players' data untouched. */
export function clearStoredPortfolioHistory(
  storage: Pick<Storage, "removeItem">,
  scope: string,
  namespace: "account" | "review" = "account",
) {
  storage.removeItem(portfolioHistoryKey(scope, namespace));
}

/** Never expose the last rendered account's chart during a scope transition. */
export function visiblePortfolioSeries(series: PortfolioSeries, snapshot: WireSnapshot | null): PortfolioSeries {
  const scope = snapshot ? JSON.stringify([snapshot.player.username, snapshot.season?.id ?? null]) : "";
  return snapshot && series.scope === scope ? series : { scope, points: [] };
}
