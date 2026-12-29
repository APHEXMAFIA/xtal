"use client";
import { useEffect } from "react";
import { ChatterFeed } from "./chatter-feed";
import { Icon } from "./icons";
import { setChatterOpen, useChatterOpen, useWideScreen } from "@/lib/chatter-open";
import type { MarketTicker } from "@/lib/market";

/** The message button that shows and hides Chatter. */
export function ChatterToggle({
  open,
  controls,
  onToggle,
  className = "",
}: {
  open: boolean;
  controls: string;
  onToggle: () => void;
  className?: string;
}) {
  const label = open ? "Hide chatter" : "Show chatter";
  return (
    <button
      type="button"
      className={`chatter-toggle ${className}`}
      aria-label={label}
      aria-expanded={open}
      aria-controls={controls}
      title={label}
      onClick={onToggle}
    >
      <Icon name="message" />
    </button>
  );
}

/** Closes the panel and puts the keyboard back on its button, not on nothing. */
function closeDock() {
  setChatterOpen(false);
  document.querySelector<HTMLButtonElement>(".chatter-fab")?.focus({ preventScroll: true });
}

/** Chatter down the right-hand side, with its button in the top right corner. It stays mounted while
 *  closed so it keeps up with prices and is already busy when opened. */
export function ChatterDock({ tickers }: { tickers: MarketTicker[] }) {
  const open = useChatterOpen();
  const wide = useWideScreen();

  // Where it covers the page, Escape closes it (unless a dialog is up and should take the key).
  useEffect(() => {
    if (!open || wide) return;
    const close = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !document.querySelector("dialog[open]"))
        closeDock();
    };
    window.addEventListener("keydown", close);
    return () => window.removeEventListener("keydown", close);
  }, [open, wide]);

  if (!tickers.length) return null;
  return (
    <>
      <ChatterToggle
        className="chatter-fab"
        open={open}
        controls="chatter-dock"
        onToggle={() => setChatterOpen(!open)}
      />
      {open && (
        <button
          type="button"
          className="chatter-backdrop"
          aria-label="Close chatter"
          tabIndex={-1}
          onClick={closeDock}
        />
      )}
      <div id="chatter-dock" className="chatter-dock" hidden={!open}>
        <ChatterFeed tickers={tickers} />
      </div>
    </>
  );
}
