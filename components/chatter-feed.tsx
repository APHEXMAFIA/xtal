"use client";
import { useEffect, useRef, useState } from "react";
import { useLiveMarket } from "./live-session";
import {
  ago,
  heat,
  makePost,
  moodFor,
  nextDelay,
  recentBps,
  track,
  type ChatterCoin,
  type ChatterPost,
  type Mood,
  type PriceSample,
} from "@/lib/chatter";
import type { MarketTicker } from "@/lib/market";

/** Prices seen in the last minute, kept between visits to the page. Fed by the normal market polls. */
const seen = new Map<string, PriceSample[]>();
const SHOWN = 30;
const START = 6;

/** The newest batch from Haiku, shared by every feed on the page. Stays empty if the site has no key. */
let newest: Partial<Record<Mood, string[]>> = {};
let askedAt = 0;
async function askForNewest() {
  if (Date.now() - askedAt < 5 * 60_000) return;
  askedAt = Date.now();
  try {
    const response = await fetch("/api/xtal/chatter", { cache: "no-store", credentials: "same-origin" });
    if (response.ok) newest = (await response.json()).posts ?? newest;
  } catch {
    // The shipped posts carry on; it asks again in a few minutes.
  }
}

export function ChatterFeed({ tickers }: { tickers: MarketTicker[] }) {
  const live = useLiveMarket();
  const ids = tickers.map((t) => t.id).join(",");
  const now = Date.parse(live?.data.snapshot.server_time ?? "");
  const coins: ChatterCoin[] = tickers.map((t) => {
    let samples = seen.get(t.id) ?? [];
    if (Number.isFinite(now) && t.price) {
      samples = track(samples, now, t.price.atoms);
      seen.set(t.id, samples);
    }
    return { id: t.id, symbol: t.symbol, bps: recentBps(samples) };
  });
  // The timer below reads the latest prices without restarting on every poll.
  const latest = useRef(coins);
  latest.current = coins;

  const [posts, setPosts] = useState<ChatterPost[]>([]);
  const [clock, setClock] = useState(0);
  const [stopped, setStopped] = useState(false);
  const nextKey = useRef(0);

  const signedIn = !!live;
  useEffect(() => {
    if (!ids || stopped) return;
    if (signedIn) void askForNewest();
    const add = (list: ChatterPost[], at: number) => {
      const post = makePost(latest.current, list, nextKey.current++, at, Math.random, newest);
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
          if (signedIn) void askForNewest();
          setClock(Date.now());
          setPosts((list) => add(list, Date.now()));
        }
        schedule();
      }, nextDelay(latest.current));
    };
    schedule();
    return () => clearTimeout(timer);
  }, [ids, stopped, signedIn]);

  // A coin that just took off should not wait out a slow, calm timer.
  const hottest = Math.max(0, ...coins.map((c) => heat(moodFor(c.bps))));
  const before = useRef(hottest);
  useEffect(() => {
    if (hottest > before.current && !stopped)
      setPosts((list) => {
        const movers = latest.current.filter((c) => heat(moodFor(c.bps)) === hottest);
        const post = makePost(movers, list, nextKey.current++, Date.now(), Math.random, newest);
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
      <p className="chatter-note">Made-up posts written by AI. Not real people, not advice.</p>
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
      <ol className="chatter-list" tabIndex={0} aria-label="Posts">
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
