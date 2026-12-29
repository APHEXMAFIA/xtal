"use client";
import { useEffect, useRef, useState } from "react";
import { useLiveMarket } from "./live-session";
import { chartKey } from "@/lib/market-state";
import {
  ago,
  heat,
  makePost,
  moodFor,
  nextDelay,
  recentBps,
  type ChatterCoin,
  type ChatterPost,
} from "@/lib/chatter";
import type { MarketTicker } from "@/lib/market";

/** The 10-minute chart: fine enough to see the last minute, and kept current by the normal price polls. */
const HISTORY_MINUTES = 10;
const SHOWN = 30;
const START = 6;

export function ChatterFeed({ tickers }: { tickers: MarketTicker[] }) {
  const live = useLiveMarket();
  const watch = live?.watchChart;
  const ids = tickers.map((t) => t.id).join(",");
  useEffect(() => {
    if (!watch || !ids) return;
    const stops = ids.split(",").map((id) => watch(id, HISTORY_MINUTES));
    return () => stops.forEach((stop) => stop());
  }, [watch, ids]);

  const now = Date.parse(live?.data.snapshot.server_time ?? "");
  const coins: ChatterCoin[] = tickers.map((t) => ({
    id: t.id,
    symbol: t.symbol,
    bps: recentBps(live?.charts?.[chartKey(t.id, HISTORY_MINUTES)], now, t.price?.atoms),
  }));
  // The timer below reads the latest prices without restarting on every poll.
  const latest = useRef(coins);
  latest.current = coins;

  const [posts, setPosts] = useState<ChatterPost[]>([]);
  const [clock, setClock] = useState(0);
  const [stopped, setStopped] = useState(false);
  const nextKey = useRef(0);

  useEffect(() => {
    if (!ids || stopped) return;
    const add = (list: ChatterPost[], at: number) => {
      const post = makePost(latest.current, list, nextKey.current++, at);
      return post ? [post, ...list].slice(0, SHOWN) : list;
    };
    // Start with a few older posts so the feed is never empty.
    setPosts((list) => {
      let filled = list.filter((p) => ids.split(",").includes(p.coinId));
      for (let age = START - filled.length; age > 0; age--)
        filled = add(filled, Date.now() - age * 7000);
      return filled;
    });
    setClock(Date.now());
    let timer: ReturnType<typeof setTimeout>;
    const schedule = () => {
      timer = setTimeout(() => {
        if (!document.hidden) {
          setClock(Date.now());
          setPosts((list) => add(list, Date.now()));
        }
        schedule();
      }, nextDelay(latest.current));
    };
    schedule();
    return () => clearTimeout(timer);
  }, [ids, stopped]);

  // A coin that just took off should not wait out a slow, calm timer.
  const hottest = Math.max(0, ...coins.map((c) => heat(moodFor(c.bps))));
  const before = useRef(hottest);
  useEffect(() => {
    if (hottest > before.current && !stopped)
      setPosts((list) => {
        const movers = latest.current.filter((c) => heat(moodFor(c.bps)) === hottest);
        const post = makePost(movers, list, nextKey.current++, Date.now());
        return post ? [post, ...list].slice(0, SHOWN) : list;
      });
    before.current = hottest;
  }, [hottest, stopped]);

  if (!tickers.length) return null;
  const loud = [...coins]
    .sort((a, b) => Math.abs(b.bps) - Math.abs(a.bps))
    .find((c) => heat(moodFor(c.bps)) > 0);
  return (
    <aside className="chatter" aria-label="Made-up posts about the coins">
      <div className="chatter-head">
        <h2>Chatter</h2>
        <button type="button" className="text-button" onClick={() => setStopped((v) => !v)}>
          {stopped ? "Resume" : "Pause"}
        </button>
      </div>
      <p className="chatter-note">Made-up posters. Not real people, not advice.</p>
      {loud && (
        <p className={`chatter-buzz ${loud.bps > 0 ? "up" : "down"}`}>
          ${loud.symbol}{" "}
          {
            { calm: "", up: "is heating up", moon: "is going wild", down: "is slipping", crash: "is melting down" }[
              moodFor(loud.bps)
            ]
          }
        </p>
      )}
      <ol className="chatter-list">
        {posts.map((post) => (
          <li key={post.key} className={`chatter-post ${post.mood}`}>
            <span className="chatter-avatar" aria-hidden="true">
              {post.person.handle.slice(0, 1)}
            </span>
            <div>
              <p className="chatter-by">
                <strong>{post.person.name}</strong>
                <span>
                  @{post.person.handle} · {ago(post.at, clock)}
                </span>
              </p>
              <p className="chatter-text">{post.text}</p>
              <p className="chatter-counts">
                <span>
                  <span aria-hidden="true">♡ </span>
                  {post.likes}
                  <span className="sr-only"> likes</span>
                </span>
                <span>
                  <span aria-hidden="true">⇄ </span>
                  {post.reposts}
                  <span className="sr-only"> reposts</span>
                </span>
              </p>
            </div>
          </li>
        ))}
      </ol>
    </aside>
  );
}
