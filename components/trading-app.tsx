"use client";
import { useLiveMarket } from "./live-session";
import { LivePortfolio, LiveHistory } from "./live-views";
import { useInterfacePreferences } from "./preferences-provider";
import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { ChartRangeControls } from "./chart-range";
import type { ChartRange } from "@/lib/chart";
import { Brand } from "./brand";
import { AccountControl } from "./account-control";
import { Icon } from "./icons";
import { TickerCard } from "./ticker-card";
import { TickerPreview } from "./ticker-preview";
import {
  filterTickers,
  type MarketFilter,
  type MarketTicker,
} from "@/lib/market";

const pages = [
  "Market",
  "Portfolio",
  "Leaderboard",
  "Trades",
  "Friends",
] as const;
type Page = (typeof pages)[number];
export function TradingApp({
  tickers,
  popularIds,
  preview,
  accountUsername,
}: {
  tickers: MarketTicker[];
  popularIds: string[];
  preview: boolean;
  accountUsername?: string;
}) {
  const live = useLiveMarket();
  const {
    preferences,
    ready: preferencesReady,
    save: savePreferences,
    warning: preferenceWarning,
  } = useInterfacePreferences();
  useEffect(() => {
    if (preferencesReady) setCollapsed(preferences.sidebar === "collapsed");
  }, [preferencesReady, preferences.sidebar]);
  const [page, setPage] = useState<Page>("Market");
  const [collapsed, setCollapsed] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [chartRange, setChartRange] = useState<ChartRange>(60);
  const [filter, setFilter] = useState<MarketFilter>("all");
  const [selected, setSelected] = useState<{
    ticker: MarketTicker;
    trigger: HTMLButtonElement;
  } | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const menuButton = useRef<HTMLButtonElement>(null);
  const sidebar = useRef<HTMLElement>(null);
  const visibleTickers = filterTickers(tickers, query, filter, popularIds);
  const [notice, setNotice] = useState("");
  function navigate(next: Page) {
    setPage(next);
    setMobileOpen(false);
    requestAnimationFrame(() => {
      window.scrollTo(0, 0);
      heading.current?.focus({ preventScroll: true });
    });
  }
  function closeMenu() {
    setMobileOpen(false);
    menuButton.current?.focus();
  }
  useEffect(() => {
    const desktop = window.matchMedia("(min-width: 701px)");
    const changed = () => {
      if (desktop.matches) setMobileOpen(false);
    };
    desktop.addEventListener("change", changed);
    return () => desktop.removeEventListener("change", changed);
  }, []);
  useEffect(() => {
    document.title = `XTAL · ${page}`;
  }, [page]);
  useEffect(() => {
    if (!mobileOpen) return;
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const node = sidebar.current!;
    node.querySelector<HTMLButtonElement>("[data-nav]")?.focus();
    function keydown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        event.preventDefault();
        setMobileOpen(false);
        menuButton.current?.focus();
      }
      if (event.key === "Tab") {
        const elements = Array.from(
          node.querySelectorAll<HTMLElement>("a,button"),
        ).filter((el) => el.getClientRects().length);
        const first = elements[0],
          last = elements[elements.length - 1];
        if (event.shiftKey && document.activeElement === first) {
          event.preventDefault();
          last?.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
          event.preventDefault();
          first?.focus();
        }
      }
    }
    document.addEventListener("keydown", keydown);
    return () => {
      document.body.style.overflow = previous;
      document.removeEventListener("keydown", keydown);
    };
  }, [mobileOpen]);
  return (
    <div
      className={`app-shell ${collapsed ? "sidebar-collapsed" : ""} ${mobileOpen ? "mobile-open" : ""}`}
    >
      <a className="skip-link" href="#main">
        Skip to content
      </a>
      {mobileOpen && (
        <button
          className="sidebar-backdrop"
          aria-label="Close navigation"
          tabIndex={-1}
          onClick={closeMenu}
        />
      )}
      <aside
        ref={sidebar}
        id="sidebar"
        className="sidebar"
        aria-label="Navigation"
        role={mobileOpen ? "dialog" : undefined}
        aria-modal={mobileOpen || undefined}
      >
        <div className="sidebar-brand">
          <Brand preview={preview} />
          <button
            className="icon-button mobile-close"
            onClick={closeMenu}
            aria-label="Close navigation"
          >
            <Icon name="close" />
          </button>
        </div>
        <nav aria-label="Main navigation">
          {pages.map((name) => (
            <button
              key={name}
              data-nav={name}
              className={`nav-button ${page === name ? "active" : ""}`}
              aria-label={name}
              aria-current={page === name ? "page" : undefined}
              onClick={() => navigate(name)}
            >
              <Icon name={name} />
              <span className="nav-label">{name}</span>
              <span className="nav-tooltip" role="tooltip">
                {name}
              </span>
            </button>
          ))}
        </nav>
        <button
          className="collapse-button"
          aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
          aria-expanded={!collapsed}
          aria-controls="sidebar"
          onClick={() => {
            const next = !collapsed;
            setCollapsed(next);
            savePreferences({
              ...preferences,
              sidebar: next ? "collapsed" : "expanded",
            });
          }}
        >
          <Icon name={collapsed ? "expand" : "collapse"} />
          <span className="nav-label">Collapse sidebar</span>
          <span className="nav-tooltip" role="tooltip">
            {collapsed ? "Expand sidebar" : "Collapse sidebar"}
          </span>
        </button>
      </aside>
      <div className="shell">
        <header className="topbar">
          <div className="topbar-start">
            <button
              ref={menuButton}
              className="icon-button mobile-menu"
              aria-label="Open navigation"
              aria-expanded={mobileOpen}
              aria-controls="sidebar"
              onClick={() => setMobileOpen(true)}
            >
              <Icon name="menu" />
            </button>
            <span className="season-label">
              {preview
                ? "Sample season"
                : live?.data.snapshot.season
                  ? `Season ${live.data.snapshot.season.id} · ${live.data.snapshot.season.status}`
                  : "No active season"}
            </span>
          </div>
          <div className="topbar-end">
            <AccountControl preview={preview} username={accountUsername} />
            {preview ? (
              <span
                className="demo-indicator"
                title="Local fixtures. No live account or trades."
              >
                Demo
              </span>
            ) : !live ? (
              <Link className="sign-in-link" href="/sign-in">
                Sign in
              </Link>
            ) : null}
          </div>
        </header>
        <main id="main" className="content">
          {live?.error && (
            <p role="alert">
              Market updates unavailable. Trading is paused.{" "}
              <button
                className="text-button"
                onClick={() => void live.refresh().catch(() => {})}
              >
                Retry
              </button>
            </p>
          )}
          {live?.uncertain && (
            <p role="alert">
              An order is unconfirmed. Open a ticker to check receipts before
              placing another order.
            </p>
          )}
          {preferenceWarning && (
            <p className="settings-warning" role="status">
              {preferenceWarning}
            </p>
          )}
          <header className="page-header">
            <h1 ref={heading} tabIndex={-1}>
              {page}
            </h1>
            {page === "Market" && (preview || live) && (
              <span className="market-count">{tickers.length} tickers</span>
            )}
          </header>
          {page === "Market" && (
            <>
              <div className="market-toolbar">
                <div
                  className="filters"
                  role="group"
                  aria-label="Ticker filters"
                >
                  {([["all", "All tickers"]] as const).map(([value, label]) => (
                    <button
                      key={value}
                      aria-pressed={filter === value}
                      onClick={() => setFilter(value)}
                    >
                      {label}
                    </button>
                  ))}
                </div>
                <label className="search">
                  <Icon name="search" />
                  <input
                    aria-label="Search tickers"
                    placeholder="Search tickers…"
                    value={query}
                    onChange={(event) => setQuery(event.target.value)}
                    autoComplete="off"
                    type="search"
                  />
                </label>
              </div>
              {preview || live ? (
                <>
                  {live && (
                    <p className="context-note">
                      Prices also drift a little between trades, like a real
                      market. Nobody controls the direction.{" "}
                      <Link href="/rules">Rules</Link>
                    </p>
                  )}
                  <div className="market-chart-toolbar">
                    <p className="market-context">
                      {!preview
                        ? "Live prices · chart history from this season"
                        : filter === "popular"
                          ? "Popular · sample selection, not live trading activity"
                          : "Sample prices and charts · change since season start"}
                    </p>
                    <ChartRangeControls
                      range={chartRange}
                      onChange={setChartRange}
                    />
                  </div>
                  <div className="ticker-grid">
                    {visibleTickers.map((ticker) => (
                      <TickerCard
                        key={ticker.id}
                        ticker={ticker}
                        range={chartRange}
                        onOpen={(ticker, trigger) =>
                          setSelected({ ticker, trigger })
                        }
                      />
                    ))}
                  </div>
                  <div className="results-status" role="status">
                    {visibleTickers.length === 0 && (
                      <div className="empty-state">
                        <h2>
                          {live && !live.data.snapshot.season
                            ? "No active season"
                            : live && !tickers.length
                              ? "No tickers yet"
                              : "No matching tickers"}
                        </h2>
                        <p>
                          {live && !tickers.length
                            ? "Tickers will appear when a season has an approved market."
                            : "Try another search."}
                        </p>
                        <button
                          className="button secondary-button"
                          onClick={() => {
                            setQuery("");
                            setFilter("all");
                          }}
                        >
                          Clear search and filters
                        </button>
                      </div>
                    )}
                  </div>
                </>
              ) : (
                <EmptyState
                  title="Market unavailable"
                  description="The market is not connected. Live tickers are unavailable."
                >
                  {process.env.NODE_ENV === "development" && (
                    <Link
                      className="button secondary-button"
                      href="/?preview=1"
                    >
                      Open demo
                    </Link>
                  )}
                </EmptyState>
              )}
            </>
          )}
          {page === "Portfolio" &&
            (live ? (
              <LivePortfolio />
            ) : (
              <>
                <section
                  className="portfolio-summary"
                  aria-label="Portfolio summary"
                >
                  {[
                    "Portfolio value",
                    "Available cash",
                    "Season return",
                    "Your ranking",
                  ].map((label) => (
                    <div key={label}>
                      <h2>{label}</h2>
                      <span
                        className="summary-value"
                        aria-label={`${label} unavailable`}
                      >
                        —
                      </span>
                    </div>
                  ))}
                </section>
                <EmptyState
                  title="Holdings unavailable"
                  description="Your cash and holdings are unavailable while the game is not connected. Demo mode does not create a portfolio."
                />
                <p className="context-note">
                  Portfolio value uses cash plus full-position sell quotes after
                  fees, supplied by the backend.
                </p>
              </>
            ))}
          {page === "Leaderboard" &&
            (live ? (
              <LiveHistory kind="leaderboard" />
            ) : (
              <>
                <div className="history-control">
                  <label htmlFor="season">Season</label>
                  <select id="season" disabled>
                    <option>Season history unavailable</option>
                  </select>
                </div>
                <EmptyState
                  title="Rankings unavailable"
                  description="Current rankings and past season results are unavailable while the game is not connected."
                />
                <p className="context-note">
                  Ranked by percent return. Holdings use full-position sell
                  quotes after fees.
                </p>
              </>
            ))}
          {page === "Trades" &&
            (live ? (
              <LiveHistory kind="trades" />
            ) : (
              <EmptyState
                title="Trade history unavailable"
                description="Trade history is unavailable while the game is not connected. Demo mode does not place orders."
              />
            ))}
          {page === "Friends" && (
            <EmptyState
              title="Friends is not available yet"
              description="This destination is unfinished. Friends is not available in this version."
            />
          )}
          {notice && <p role="status">{notice}</p>}
          {!preview && !live && page !== "Friends" && (
            <button
              className="text-button connection-note"
              onClick={() =>
                setNotice(
                  "Backend integration is pending. No connection or trading request was sent.",
                )
              }
            >
              Connection details
            </button>
          )}
        </main>
      </div>
      {selected && (
        <TickerPreview
          key={selected.ticker.id}
          ticker={
            tickers.find((t) => t.id === selected.ticker.id) || {
              ...selected.ticker,
              status: "unavailable",
            }
          }
          trigger={selected.trigger}
          preview={preview}
          onClose={() => setSelected(null)}
        />
      )}
    </div>
  );
}
function EmptyState({
  title,
  description,
  children,
}: {
  title: string;
  description: string;
  children?: React.ReactNode;
}) {
  return (
    <section className="empty-state">
      <h2>{title}</h2>
      <p>{description}</p>
      {children}
    </section>
  );
}
