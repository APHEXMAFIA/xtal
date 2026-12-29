"use client";
import { useEffect, useId, useMemo, useState } from "react";
import { formatRoundedAmount } from "@/lib/format";
import { nearestObservation, observationAtTime, type ChartObservation } from "@/lib/chart-display";
import { buildCandles } from "@/lib/candles";
import { PriceGraphic } from "./price-graphic";
const CHART_MODE_KEY = "xtal-chart-mode";
export function InteractiveChart({
  points,
  label,
  unit = "XT",
  direction = "neutral",
  stepped = false,
  overlay,
  candleWindow,
}: {
  points: ChartObservation[];
  label: string;
  unit?: string;
  direction?: string;
  stepped?: boolean;
  /** Extra markers drawn over the plot, positioned in percent of it. */
  overlay?: React.ReactNode;
  /** The window these points cover. Given, the reader can switch between a line and candles. */
  candleWindow?: { minutes: number; now: number };
}) {
  const id = useId().replace(/:/g, ""),
    [active, setActive] = useState<string | null>(null),
    [mode, setMode] = useState<"line" | "candles">("line");
  const canCandle = stepped && !!candleWindow;
  useEffect(() => {
    if (!canCandle) return;
    try {
      const saved = window.localStorage.getItem(CHART_MODE_KEY);
      if (saved === "candles" || saved === "line") setMode(saved);
    } catch { }
  }, [canCandle]);
  const changeMode = (next: "line" | "candles") => {
    setMode(next);
    try {
      window.localStorage.setItem(CHART_MODE_KEY, next);
    } catch { }
  };
  const showCandles = canCandle && mode === "candles";
  const minutes = candleWindow?.minutes ?? 0, now = candleWindow?.now ?? 0;
  const candles = useMemo(() => (showCandles ? buildCandles(points, minutes, now) : []), [showCandles, points, minutes, now]);
  // What the pointer and arrow keys step through: recorded prices, or candles.
  const stops: ChartObservation[] = useMemo(
    () => (showCandles ? candles.map((c) => ({ at: c.at, x: c.x, y: c.closeY, atoms: c.close, scale: c.scale })) : points),
    [showCandles, candles, points],
  );
  const index = observationAtTime(stops, active),
    selected = index === null ? null : stops[index];
  const activeCandle = showCandles ? candles[index ?? candles.length - 1] : undefined;
  const readout = selected ?? stops.at(-1);
  const timeFormatter = useMemo(() => new Intl.DateTimeFormat(undefined, {
    month: "short", day: "numeric", hour: "numeric", minute: "2-digit", second: "2-digit",
  }), []);
  const time = (at: string) => timeFormatter.format(new Date(at));
  const fmt = (atoms: string, scale: number) => formatRoundedAmount({ atoms, scale, unit });
  const text = !selected
    ? "Hover, touch, or use arrow keys to explore"
    : activeCandle
      ? `Open ${fmt(activeCandle.open, activeCandle.scale)}, high ${fmt(activeCandle.high, activeCandle.scale)}, low ${fmt(activeCandle.low, activeCandle.scale)}, close ${fmt(activeCandle.close, activeCandle.scale)} ${unit} · from ${time(activeCandle.at)}${activeCandle.catchup ? " · catch-up move" : ""}`
      : `${fmt(selected.atoms, selected.scale)} ${unit} · ${time(selected.at)}`;
  const line = useMemo(() => stepped ? "" : points.map((p) => `${p.x},${p.y}`).join(" "), [points, stepped]);
  return (
    <div className={`interactive-chart ${direction}`}>
      <div className="chart-readout-row">
        <div className="chart-readout" aria-hidden="true">
          {readout ? (
            <>
              <strong>
                {formatRoundedAmount({
                  atoms: readout.atoms,
                  scale: readout.scale,
                  unit,
                })}{" "}
                <small>{unit}</small>
              </strong>
              <time dateTime={readout.at}>{time(readout.at)}</time>
              {activeCandle && (
                <span className="candle-readout">
                  <span>O {fmt(activeCandle.open, activeCandle.scale)}</span>
                  <span>H {fmt(activeCandle.high, activeCandle.scale)}</span>
                  <span>L {fmt(activeCandle.low, activeCandle.scale)}</span>
                  <span>C {fmt(activeCandle.close, activeCandle.scale)}</span>
                  {activeCandle.catchup && <span>Catch-up move</span>}
                </span>
              )}
            </>
          ) : (
            <span>{text}</span>
          )}
        </div>
        {canCandle && (
          <div className="chart-mode-toggle" role="group" aria-label="Chart style">
            <button
              type="button"
              aria-pressed={mode === "line"}
              onClick={() => changeMode("line")}
            >
              Line
            </button>
            <button
              type="button"
              aria-pressed={mode === "candles"}
              onClick={() => changeMode("candles")}
            >
              Candles
            </button>
          </div>
        )}
      </div>
      <div
        className="chart-explorer"
        role="slider"
        tabIndex={0}
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={Math.max(0, stops.length - 1)}
        aria-valuenow={index ?? 0}
        aria-valuetext={
          selected ? text : "Use arrow keys to explore value and time"
        }
        onFocus={() => setActive(stops[0]?.at ?? null)}
        onBlur={() => setActive(null)}
        onPointerLeave={(e) => {
          if (e.pointerType !== "touch") setActive(null);
        }}
        onPointerMove={(e) => {
          const r = e.currentTarget.getBoundingClientRect();
          setActive(
            stops[nearestObservation(stops, (320 * (e.clientX - r.left)) / r.width)]?.at ?? null,
          );
        }}
        onPointerDown={(e) => {
          const r = e.currentTarget.getBoundingClientRect();
          setActive(
            stops[nearestObservation(stops, (320 * (e.clientX - r.left)) / r.width)]?.at ?? null,
          );
        }}
        onKeyDown={(e) => {
          if (
            ![
              "ArrowLeft",
              "ArrowRight",
              "ArrowUp",
              "ArrowDown",
              "Home",
              "End",
            ].includes(e.key)
          )
            return;
          e.preventDefault();
          setActive((old) => stops[
            e.key === "Home"
              ? 0
              : e.key === "End"
                ? stops.length - 1
                : Math.max(
                    0,
                    Math.min(
                      stops.length - 1,
                      (observationAtTime(stops, old) ?? 0) +
                        (["ArrowRight", "ArrowUp"].includes(e.key) ? 1 : -1),
                    ),
                  )]?.at ?? null,
          );
        }}
      >
        <div className="chart-plot">
        <svg
          className="trend large"
          viewBox="0 0 320 80"
          preserveAspectRatio="none"
          aria-hidden="true"
        >
          <defs>
            <linearGradient id={id} x1="0" y1="0" x2="0" y2="1">
              <stop stopColor="currentColor" stopOpacity=".12" />
              <stop offset="1" stopColor="currentColor" stopOpacity="0" />
            </linearGradient>
          </defs>
          {!stepped && <polygon
            points={`${points[0]?.x ?? 0},80 ${line} ${points.at(-1)?.x ?? 320},80`}
            fill={`url(#${id})`}
          />}
          {showCandles ? (
            <g className="candles-layer">
              {candles.map((c) => {
                const height = Math.max(0.6, Math.abs(c.closeY - c.openY));
                return (
                  <g key={c.at} className={`candle-${c.direction}${c.catchup ? " candle-catchup" : ""}`}>
                    <line
                      className="candle-wick"
                      x1={c.x}
                      x2={c.x}
                      y1={c.highY}
                      y2={c.lowY}
                      stroke="currentColor"
                      strokeWidth="1.2"
                      vectorEffect="non-scaling-stroke"
                    />
                    <rect
                      x={c.x - c.width / 2}
                      y={(c.openY + c.closeY - height) / 2}
                      width={c.width}
                      height={height}
                      fill="currentColor"
                      vectorEffect="non-scaling-stroke"
                    />
                  </g>
                );
              })}
            </g>
          ) : stepped ? <PriceGraphic points={points}/> : <polyline
            points={line}
            fill="none"
            stroke="currentColor"
            strokeWidth="1.7"
            vectorEffect="non-scaling-stroke"
          />}
          {selected && (
            <>
              <line
                x1={selected.x}
                x2={selected.x}
                y1="0"
                y2="80"
                stroke="currentColor"
                strokeDasharray="3 3"
                strokeWidth="1"
                vectorEffect="non-scaling-stroke"
              />
            </>
          )}
        </svg>
        {overlay}
        {readout && !showCandles && <span className="chart-selected-dot" aria-hidden="true" style={{left:`${readout.x / 320 * 100}%`,top:`${readout.y / 80 * 100}%`}} />}
        </div>
      </div>
    </div>
  );
}
