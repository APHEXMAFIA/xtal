"use client";
import { cash } from "@/lib/live-display";
import { formatAmount } from "@/lib/format";
import { MarketStatus, useLiveMarket } from "./live-session";
import { LivePortfolio, LiveHistory } from "./live-views";
import { useInterfacePreferences } from "./preferences-provider";
import { useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { PageTransition } from "@/lib/page-transition";
import Link from "next/link";
import { ChartRangeControls } from "./chart-range";
import type { ChartRange } from "@/lib/chart";
import { Brand } from "./brand";
import { AccountControl } from "./account-control";
import { AfterHoursBadge } from "./after-hours-badge";
import { Icon } from "./icons";
import { TickerCard } from "./ticker-card";
import { TickerPreview } from "./ticker-preview";
import {
  filterTickers,
  type MarketFilter,
  type MarketTicker,
} from "@/lib/market";

import { pages, pageFromView, pageUrl, type Page } from "@/lib/navigation";
import { unreadLabel, useInboxUnread } from "@/lib/inbox";
export function TradingApp({
  tickers,
  popularIds,
  preview,
  accountUsername,
  initialPage = "Market",
}: {
  tickers: MarketTicker[];
  popularIds: string[];
  preview: boolean;
  accountUsername?: string;
  initialPage?: Page;
}) {
  const live = useLiveMarket();
  const unread = useInboxUnread();
  const {
    warning: preferenceWarning,
    preferences,
    ready: preferencesReady,
  } = useInterfacePreferences();
  const [page, setPage] = useState<Page>(initialPage);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [chartRange, setChartRange] = useState<ChartRange>(60);
  const rangeTouched = useRef(false);
  useEffect(() => {
    if (preferencesReady && !rangeTouched.current)
      setChartRange(preferences.defaultChartRange ?? 60);
  }, [preferencesReady, preferences.defaultChartRange]);
  const [filter, setFilter] = useState<MarketFilter>("all");
  const [selected, setSelected] = useState<{
    ticker: MarketTicker;
    trigger: HTMLButtonElement;
    initialSide?: "buy" | "sell";
  } | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const menuButton = useRef<HTMLButtonElement>(null);
  const sidebar = useRef<HTMLElement>(null);
  const pageTransition = useRef(new PageTransition());
  const scrollPositions = useRef<Partial<Record<Page, number>>>({});
  useEffect(
    () => () => {
      pageTransition.current.cancel();
    },
    [],
  );
  const visibleTickers = filterTickers(tickers, query, filter, popularIds);
  const [notice, setNotice] = useState("");
  function navigate(next: Page, push = true) {
    scrollPositions.current[page] = window.scrollY;
    const reduce =
      preferences.motion === "reduce" ||
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    pageTransition.current.run(
      () => {
        if (push) {
          const url = pageUrl(window.location.href, next);
          if (
            url !==
            window.location.pathname +
              window.location.search +
              window.location.hash
          )
            window.history.pushState(null, "", url);
        }
        flushSync(() => {
          setPage(next);
          setMobileOpen(false);
          if (!live?.busy) setSelected(null);
        });
        window.scrollTo({
          top: scrollPositions.current[next] ?? 0,
          behavior: "instant",
        });
        heading.current?.focus({ preventScroll: true });
      },
      reduce || next === page,
      document.startViewTransition
        ? (update) => document.startViewTransition(update)
        : undefined,
    );
  }
  useEffect(() => {
    const restore = () =>
      navigate(
        pageFromView(new URLSearchParams(window.location.search).get("view")),
        false,
      );
    window.addEventListener("popstate", restore);
    return () => window.removeEventListener("popstate", restore);
  }, [page, preferences.motion, live?.busy]);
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
    <div className={`app-shell ${mobileOpen ? "mobile-open" : ""}`}>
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
          <Link
            className="nav-button"
            href={preview ? "/friends?preview=1" : "/friends"}
          >
            <Icon name="Friends" />
            <span className="nav-label">Friends</span>
          </Link>
          {live && (
            <Link className="nav-button" href="/inbox" aria-label={unreadLabel(unread)}>
              <Icon name="Inbox" />
              <span className="nav-label">Inbox</span>
              {unread > 0 && <span className="inbox-count" aria-hidden="true">{unread >= 99 ? "99+" : unread}</span>}
            </Link>
          )}
        </nav>
        <div className="sidebar-footer">
          <div className="sidebar-balance" aria-label="Your money">
            <span className="balance-label">Available cash</span>
            <strong>
              {live && !live.error && live.data.snapshot.player.cash !== null
                ? `${formatAmount(cash(live.data.snapshot.player.cash))} XT`
                : "—"}
            </strong>
            <span className="balance-worth">
              Portfolio value{live?.valuationEstimated ? " (estimate)" : ""}{" "}
              <b>
                {live &&
                !live.error &&
                live.data.snapshot.player.net_worth !== null
                  ? `${formatAmount(cash(live.data.snapshot.player.net_worth))} XT`
                  : "—"}
              </b>
            </span>
          </div>
          <AccountControl preview={preview} username={accountUsername} />
        </div>
      </aside>
      <div className="shell">
        <header className="topbar market-topbar">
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
          </div>
          <div className="topbar-end">
            <AfterHoursBadge />
            {live && (
              <Link className="icon-button topbar-inbox" href="/inbox" aria-label={unreadLabel(unread)}>
                <Icon name="Inbox" />
                {unread > 0 && <span className="inbox-count" aria-hidden="true">{unread >= 99 ? "99+" : unread}</span>}
              </Link>
            )}
            {live && !live.error && live.data.snapshot.player.cash !== null && (
              <span className="topbar-cash" aria-label="Available cash">
                {formatAmount(cash(live.data.snapshot.player.cash))} XT
              </span>
            )}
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
          <MarketStatus />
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
          <header
            className={`page-header ${page === "Market" ? "market-page-header" : ""}`}
          >
            <div className="page-title-group">
              <h1 ref={heading} tabIndex={-1}>
                {page}
              </h1>
              {preview && <span className="demo-indicator">Demo</span>}
              {page === "Market" && live?.reviewOnly && (
                <button
                  className="most-traded-button"
                  type="button"
                  disabled
                  title="Recent trading activity is not available yet."
                >
                  Most traded
                </button>
              )}
            </div>
            {page === "Market" && (preview || live) && (
              <span className="market-count">{tickers.length} tickers</span>
            )}
          </header>
          <div className="page-body">
            {page === "Market" && (
              <>
                <div className="market-toolbar">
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
                  <ChartRangeControls
                    range={chartRange}
                    onChange={(next) => {
                      rangeTouched.current = true;
                      setChartRange(next);
                    }}
                  />
                </div>
                {preview || live ? (
                  <>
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
                <LivePortfolio
                  onTrade={(id, initialSide, trigger) => {
                    const ticker = tickers.find((t) => t.id === id);
                    if (ticker) setSelected({ ticker, trigger, initialSide });
                  }}
                />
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
                    Portfolio value uses cash plus full-position sell quotes
                    after fees, supplied by the backend.
                  </p>
                </>
              ))}
            {page === "Portfolio" && (
              <section
                className="personal-trades"
                aria-labelledby="personal-trades-title"
              >
                <h2 id="personal-trades-title">Your trades</h2>
                {live ? (
                  <LiveHistory kind="trades" />
                ) : (
                  <EmptyState
                    title="Trade history unavailable"
                    description="Your private trade history will appear here when connected."
                  />
                )}
              </section>
            )}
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
            {notice && <p role="status">{notice}</p>}
            {!preview && !live && (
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
          </div>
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
          initialSide={selected.initialSide}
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
