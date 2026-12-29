"use client";
import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { Brand } from "./brand";
import type { ChatActionCard } from "@/lib/server/agent-chat";

type ChatMessage = {
  id: string;
  role: "user" | "assistant";
  content: string;
  cards?: ChatActionCard[];
};

const STARTERS = [
  "Show my wallet",
  "Top movers",
  "Buy 5 XT of LOSI",
  "Quote 5 XT of VORT",
  "Sell all ROGUE",
];

function fmtBps(bps: string | null) {
  if (!bps) return "0.00%";
  const n = Number(bps);
  if (!Number.isFinite(n)) return "—";
  const sign = n > 0 ? "+" : n < 0 ? "−" : "";
  return `${sign}${(Math.abs(n) / 100).toFixed(2)}%`;
}

export function AgentChat() {
  const [messages, setMessages] = useState<ChatMessage[]>([
    {
      id: "welcome",
      role: "assistant",
      content:
        "I'm your XTAL AI Trader. Ask about your wallet, scan top movers, get quotes, or tell me to buy and sell coins directly.",
    },
  ]);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [mode, setMode] = useState<"llm" | "builtin" | null>(null);
  const endRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages, busy]);

  async function send(text: string) {
    const trimmed = text.trim();
    if (!trimmed || busy) return;
    const userMsg: ChatMessage = { id: crypto.randomUUID(), role: "user", content: trimmed };
    const next = [...messages, userMsg];
    setMessages(next);
    setInput("");
    setBusy(true);

    try {
      const res = await fetch("/api/xtal/agent-chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          messages: next.map((m) => ({ role: m.role, content: m.content })),
        }),
      });
      if (res.status === 401) {
        setMessages((old) => [
          ...old,
          {
            id: crypto.randomUUID(),
            role: "assistant",
            content: "Please sign in first so I can access your wallet and place trades.",
          },
        ]);
        return;
      }
      const data = (await res.json()) as {
        ok?: boolean;
        reply?: string;
        mode?: "llm" | "builtin";
        cards?: ChatActionCard[];
        message?: string;
      };
      if (!res.ok || !data.ok) {
        setMessages((old) => [
          ...old,
          {
            id: crypto.randomUUID(),
            role: "assistant",
            content: data.message || "Something went wrong. Try again in a moment.",
          },
        ]);
        return;
      }
      if (data.mode) setMode(data.mode);
      setMessages((old) => [
        ...old,
        {
          id: crypto.randomUUID(),
          role: "assistant",
          content: data.reply ?? "Done.",
          cards: data.cards ?? [],
        },
      ]);
    } catch {
      setMessages((old) => [
        ...old,
        {
          id: crypto.randomUUID(),
          role: "assistant",
          content: "Network error — could not reach the trading agent.",
        },
      ]);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="ai-page">
      <header className="ai-topbar">
        <Brand />
        <nav className="ai-nav">
          <Link href="/">Market</Link>
          <Link href="/wallet">Wallet</Link>
          <Link href="/settings">Settings</Link>
        </nav>
      </header>
      <main className="ai-main">
        <div className="ai-head">
          <div>
            <h1>XTAL AI Trader</h1>
            <p>Chat to check your wallet, scan movers, quote, and execute live trades.</p>
          </div>
          {mode && (
            <span className="ai-mode-badge">
              {mode === "llm" ? "LLM Agent" : "Live Agent"}
            </span>
          )}
        </div>

        <div className="ai-messages" role="log" aria-live="polite">
          {messages.map((m) => (
            <article key={m.id} className={`ai-msg ai-msg-${m.role}`}>
              <p className="ai-msg-text">{m.content}</p>
              {m.cards?.map((card, i) => (
                <div key={i} className={`ai-card ai-card-${card.kind}`}>
                  {card.kind === "trade" && (
                    <>
                      <strong>
                        {card.side === "buy" ? "Bought" : "Sold"} {card.coins} {card.symbol}
                      </strong>
                      <span>
                        {card.side === "buy" ? `${card.grossCash} XT spent` : `${card.netCash} XT received`} · Fee {card.fee} XT · #{card.receiptId}
                      </span>
                    </>
                  )}
                  {card.kind === "quote" && (
                    <>
                      <strong>
                        Quote: {card.side.toUpperCase()} {card.symbol}
                      </strong>
                      <span>
                        {card.ok ? `Est. ${card.estimatedOut} · Fee ${card.fee}` : `Blocked: ${card.code}`}
                      </span>
                    </>
                  )}
                  {card.kind === "wallet" && (
                    <>
                      <strong>
                        Wallet: {card.netWorth} XT ({fmtBps(card.returnBps)})
                      </strong>
                      <span>
                        Cash {card.cash} XT{card.rank ? ` · Rank #${card.rank}` : ""}
                      </span>
                      {card.holdings.length > 0 && (
                        <ul className="ai-card-list">
                          {card.holdings.map((h) => (
                            <li key={h.symbol}>
                              <strong>{h.symbol}</strong> {h.coins} ({h.valueCash} XT)
                            </li>
                          ))}
                        </ul>
                      )}
                    </>
                  )}
                  {card.kind === "market" && (
                    <ul className="ai-card-list">
                      {card.tickers.map((t) => (
                        <li key={t.id}>
                          <strong>{t.symbol}</strong> {t.priceXt} XT{" "}
                          <span className={Number(t.changeBps) >= 0 ? "positive" : "negative"}>
                            {fmtBps(t.changeBps)}
                          </span>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              ))}
            </article>
          ))}
          {busy && (
            <article className="ai-msg ai-msg-assistant">
              <p className="ai-msg-text">Thinking…</p>
            </article>
          )}
          <div ref={endRef} />
        </div>

        <div className="ai-starters" role="group" aria-label="Quick prompts">
          {STARTERS.map((s) => (
            <button key={s} type="button" disabled={busy} onClick={() => void send(s)}>
              {s}
            </button>
          ))}
        </div>

        <form
          className="ai-composer"
          onSubmit={(e) => {
            e.preventDefault();
            void send(input);
          }}
        >
          <input
            type="text"
            placeholder='Try "Buy 10 XT of LOSI" or "Show my wallet"'
            value={input}
            disabled={busy}
            onChange={(e) => setInput(e.target.value)}
            maxLength={500}
          />
          <button type="submit" className="button" disabled={busy || !input.trim()}>
            Send
          </button>
        </form>
      </main>
    </div>
  );
}
