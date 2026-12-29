"use client";
// Whether Chatter is showing. Beside the market on wide screens it starts open and the choice is saved.
// On narrow screens it covers the page, so it starts closed and is only remembered until a reload.
import { useSyncExternalStore } from "react";

const KEY = "xtal-chatter-open";
export const WIDE_QUERY = "(min-width: 1024px)";

const listeners = new Set<() => void>();
let saved: boolean | undefined;
let narrowOpen = false;

const wide = () => window.matchMedia(WIDE_QUERY).matches;

function savedChoice() {
  if (saved === undefined) {
    try {
      saved = window.localStorage.getItem(KEY) !== "0";
    } catch {
      saved = true;
    }
  }
  return saved;
}

export function setChatterOpen(open: boolean) {
  if (wide()) {
    saved = open;
    try {
      window.localStorage.setItem(KEY, open ? "1" : "0");
    } catch {
      // Private browsing can refuse storage; the choice still holds until a reload.
    }
  } else narrowOpen = open;
  listeners.forEach((listener) => listener());
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  const query = window.matchMedia(WIDE_QUERY);
  query.addEventListener("change", listener);
  return () => {
    listeners.delete(listener);
    query.removeEventListener("change", listener);
  };
}

export const useChatterOpen = () =>
  useSyncExternalStore(
    subscribe,
    () => (wide() ? savedChoice() : narrowOpen),
    () => false,
  );

export const useWideScreen = () =>
  useSyncExternalStore(subscribe, wide, () => false);
