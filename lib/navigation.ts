export const pages = ["Market", "Portfolio", "Leaderboard", "Trades", "Friends"] as const;
export type Page = (typeof pages)[number];
export function pageFromView(view: string | null | undefined): Page {
  return pages.find(page => page.toLowerCase() === view) ?? "Market";
}
/** Only writes a section token; preserves other query parameters and fragments. */
export function pageUrl(href: string, page: Page): string {
  const url = new URL(href);
  if (page === "Market") url.searchParams.delete("view");
  else url.searchParams.set("view", page.toLowerCase());
  return `${url.pathname}${url.search}${url.hash}`;
}
