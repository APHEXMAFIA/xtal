"use client";
import { useCallback, useEffect, useState } from "react";
import { cash, toAtoms } from "@/lib/live-display";
import { formatAmount } from "@/lib/format";

type AgentKeyItem = {
  id: string;
  label: string;
  key_prefix: string;
  can_trade: boolean;
  max_trade_cash: string | null;
  created_at: string;
  last_used_at: string | null;
};

type CreatedKey = AgentKeyItem & { key: string };

export function AgentKeysCard() {
  const [keys, setKeys] = useState<AgentKeyItem[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [label, setLabel] = useState("");
  const [canTrade, setCanTrade] = useState(false);
  const [maxXt, setMaxXt] = useState("10");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [created, setCreated] = useState<CreatedKey | null>(null);
  const [copied, setCopied] = useState<"" | "key" | "prompt">("");

  const loadKeys = useCallback(async () => {
    try {
      const res = await fetch("/api/xtal/agent-keys", { cache: "no-store" });
      if (!res.ok) {
        setLoaded(true);
        return;
      }
      const data = (await res.json()) as { ok?: boolean; keys?: AgentKeyItem[] };
      if (data.ok && Array.isArray(data.keys)) setKeys(data.keys);
    } catch {
      // keep existing state
    } finally {
      setLoaded(true);
    }
  }, []);

  useEffect(() => {
    void loadKeys();
  }, [loadKeys]);

  async function createKey(event: React.FormEvent) {
    event.preventDefault();
    setError("");
    setCopied("");
    const trimmed = label.trim();
    if (!trimmed) {
      setError("Give this key a short name (like Muse or Claude).");
      return;
    }
    let maxCash: string | null = null;
    if (canTrade && maxXt.trim() !== "") {
      const atoms = toAtoms(maxXt.trim(), 2);
      if (!atoms || BigInt(atoms) <= 0n) {
        setError("Max XT per trade must be a positive amount (up to 2 decimal places), or leave blank for no extra cap.");
        return;
      }
      maxCash = atoms;
    }
    setBusy(true);
    try {
      const res = await fetch("/api/xtal/agent-keys", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          label: trimmed,
          can_trade: canTrade,
          max_trade_cash: maxCash,
        }),
      });
      const data = (await res.json()) as { ok?: boolean; key?: CreatedKey; code?: string };
      if (!res.ok || !data.ok || !data.key) {
        setError(
          data.code === "TOO_MANY_KEYS"
            ? "You can have up to 5 active API keys. Revoke an old one first."
            : "Could not create API key. Check your label and try again.",
        );
        return;
      }
      setCreated(data.key);
      setLabel("");
      await loadKeys();
    } catch {
      setError("Network error while creating API key.");
    } finally {
      setBusy(false);
    }
  }

  async function revokeKey(id: string) {
    setError("");
    setBusy(true);
    try {
      const res = await fetch(`/api/xtal/agent-keys?id=${encodeURIComponent(id)}`, {
        method: "DELETE",
      });
      if (!res.ok) {
        setError("Could not revoke API key.");
        return;
      }
      if (created?.id === id) setCreated(null);
      await loadKeys();
    } catch {
      setError("Network error while revoking API key.");
    } finally {
      setBusy(false);
    }
  }

  async function copyText(kind: "key" | "prompt", text: string) {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(kind);
      setTimeout(() => setCopied((c) => (c === kind ? "" : c)), 2000);
    } catch {
      setError("Copy failed — select and copy the text manually.");
    }
  }

  const origin = typeof window !== "undefined" ? window.location.origin : "https://xtal-chi.vercel.app";
  const aiSnippet = created
    ? `You can connect to my XTAL account using these endpoints with header "Authorization: Bearer ${created.key}":
- GET ${origin}/api/agent/wallet (my cash, net worth, holdings, rank)
- GET ${origin}/api/agent/market (all live tickers, prices, rules)
- GET ${origin}/api/agent/trades (my recent trade receipts)
- POST ${origin}/api/agent/quote {"ticker_id":"...","side":"buy"|"sell","amount":"..."}
${created.can_trade ? `- POST ${origin}/api/agent/trade {"ticker_id":"...","side":"buy"|"sell","amount":"...","min_out":"..."} (amounts: buy in hundredths of XT, sell in 1e-6 coins${created.max_trade_cash ? `; capped at ${formatAmount(cash(created.max_trade_cash))} XT per trade` : ""})` : "(This key is read-only — it cannot place trades.)"}`
    : "";

  return (
    <section className="agent-keys-card" aria-labelledby="agent-keys-title">
      <div className="agent-keys-head">
        <h2 id="agent-keys-title">Connect an AI / API keys</h2>
        <p>
          Create a personal key so Muse, Claude, or any script can check your wallet
          {canTrade ? " and place trades" : ""}. Keys are stored hashed, never shown again, and can
          be revoked anytime.
        </p>
      </div>

      <form className="agent-keys-form" onSubmit={(e) => void createKey(e)} noValidate>
        <div className="agent-keys-row">
          <label className="agent-field">
            <span>Key name</span>
            <input
              type="text"
              maxLength={40}
              placeholder="e.g. Muse"
              value={label}
              disabled={busy}
              onChange={(e) => setLabel(e.target.value)}
            />
          </label>
          {canTrade && (
            <label className="agent-field">
              <span>Max XT per trade (optional)</span>
              <input
                type="text"
                inputMode="decimal"
                placeholder="10.00"
                value={maxXt}
                disabled={busy}
                onChange={(e) => setMaxXt(e.target.value)}
              />
            </label>
          )}
        </div>
        <label className="agent-check">
          <input
            type="checkbox"
            checked={canTrade}
            disabled={busy}
            onChange={(e) => setCanTrade(e.target.checked)}
          />
          <span>Allow this AI to place Buy and Sell trades on my behalf</span>
        </label>
        {error && (
          <p className="field-error" role="alert">
            {error}
          </p>
        )}
        <button className="button" type="submit" disabled={busy || keys.length >= 5}>
          {busy ? "Creating…" : "Create API key"}
        </button>
      </form>

      {created && (
        <div className="agent-key-reveal" role="status">
          <strong>Save your key now — it won&apos;t be shown again</strong>
          <code className="agent-key-value">{created.key}</code>
          <div className="agent-key-actions">
            <button
              type="button"
              className="button secondary-button"
              onClick={() => void copyText("key", created.key)}
            >
              {copied === "key" ? "Key copied!" : "Copy key"}
            </button>
            <button
              type="button"
              className="button secondary-button"
              onClick={() => void copyText("prompt", aiSnippet)}
            >
              {copied === "prompt" ? "Instructions copied!" : "Copy AI setup prompt"}
            </button>
          </div>
        </div>
      )}

      <div className="agent-keys-list">
        <h3>Active keys ({keys.length}/5)</h3>
        {!loaded ? (
          <p className="secondary">Loading keys…</p>
        ) : keys.length === 0 ? (
          <p className="secondary">No active API keys yet.</p>
        ) : (
          <ul>
            {keys.map((k) => (
              <li key={k.id} className="agent-key-item">
                <div>
                  <strong>{k.label}</strong>{" "}
                  <code className="agent-prefix">{k.key_prefix}</code>
                  <p className="agent-meta">
                    {k.can_trade ? "Can trade" : "Read-only"}
                    {k.can_trade && k.max_trade_cash
                      ? ` · Max ${formatAmount(cash(k.max_trade_cash))} XT/trade`
                      : ""}
                    {k.last_used_at
                      ? ` · Last used ${new Date(k.last_used_at).toLocaleString()}`
                      : " · Never used"}
                  </p>
                </div>
                <button
                  type="button"
                  className="button secondary-button"
                  disabled={busy}
                  onClick={() => void revokeKey(k.id)}
                >
                  Revoke
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}
