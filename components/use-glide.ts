"use client";
import { useLayoutEffect, useRef, useState } from "react";

export const GLIDE_MS = 300;

/** Counts a price from what is on screen to its new value. Ends on the exact value; jumps straight there
 *  for a different coin or when motion is reduced. */
export function useGlide(id: string, atoms: string | null) {
  const [glide, setGlide] = useState<{ id: string; atoms: string } | null>(null);
  const onScreen = useRef<{ id: string; atoms: string } | null>(null);
  useLayoutEffect(() => {
    const from = onScreen.current;
    if (!atoms) { onScreen.current = null; setGlide(null); return; }
    const still = document.documentElement.dataset.motion === "reduce" ||
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (!from || from.id !== id || from.atoms === atoms || still) {
      onScreen.current = { id, atoms };
      setGlide(null);
      return;
    }
    const start = Number(from.atoms), change = Number(atoms) - start;
    let frame = 0, began: number | undefined;
    const show = (value: string) => { onScreen.current = { id, atoms: value }; setGlide({ id, atoms: value }); };
    // Before paint, so the new value never flashes up ahead of the count.
    show(from.atoms);
    const step = (time: number) => {
      began ??= time;
      const t = Math.min(1, (time - began) / GLIDE_MS);
      if (t === 1) { onScreen.current = { id, atoms }; setGlide(null); return; }
      show(String(Math.round(start + change * (1 - (1 - t) ** 3))));
      frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frame);
  }, [id, atoms]);
  return glide && glide.id === id ? glide.atoms : atoms;
}
