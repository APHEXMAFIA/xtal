// get_profile carries season ids only; get_seasons also carries each season's public display number. The
// /profile route copies the numbers in so the profile names seasons the way the leaderboard does ("Season 1" for
// id 2). A season the list does not include gets null and its label falls back to the id.
export function withSeasonNumbers(profile: unknown, seasons: unknown): unknown {
  if (!Array.isArray(seasons) || !profile || typeof profile !== "object") return profile;
  const numbers = new Map<string, number | null>();
  for (const s of seasons)
    if (s && typeof s.id === "string") numbers.set(s.id, Number.isInteger(s.number) ? s.number : null);
  const p = profile as { current?: { season?: { id?: unknown } | null }; history?: unknown };
  const season = p.current?.season;
  return {
    ...p,
    current: season && p.current ? { ...p.current, season: { ...season, number: numbers.get(String(season.id)) ?? null } } : p.current,
    history: Array.isArray(p.history)
      ? p.history.map((h) => (h && typeof h === "object" ? { ...h, number: numbers.get(String(h.season_id)) ?? null } : h))
      : p.history,
  };
}
