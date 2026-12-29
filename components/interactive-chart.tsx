"use client";
import { useEffect, useId, useMemo, useState } from "react";
import { formatRoundedAmount } from "@/lib/format";
import { nearestObservation, observationAtTime, type ChartObservation } from "@/lib/chart-display";
import { buildCandles, nearestCandle } from "@/lib/candles";
import { PriceGraphic } from "./price-graphic";
const CHART_MODE_KEY = "xtal-chart-mode";
export function InteractiveChart({
  points,
  label,
  unit = "XT",
  direction = "neutral",
  stepped = false,
  overlay,
}: {
  points: ChartObservation[];
  label: string;
  unit?: string;
  direction?: string;
  stepped?: boolean;
  /** Extra markers drawn over the plot, positioned in percent of it. */
  overlay?: React.ReactNode;
}) {
  const id = useId().replace(/:/g, ""),
    [active, setActive] = useState<string | null>(null),
    [mode, setMode] = useState<"line" | "candles">("line");
  useEffect(() => {
    if (!stepped) return;
    try {
      const saved = window.localStorage.getItem(CHART_MODE_KEY);
      if (saved === "candles" || saved === "line") setMode(saved);
    } catch { }
  }, [stepped]);
  const changeMode = (next: "line" | "candles") => {
    setMode(next);
    try {
      window.localStorage.setItem(CHART_MODE_KEY, next);
    } catch { }
  };
  const showCandles = stepped && mode === "candles";
  const candles = useMemo(() => (showCandles ? buildCandles(points, 28) : []), [showCandles, points]);
  const index = observationAtTime(points, active),
    selected = index === null ? null : points[index];
  const activeCandle = useMemo(() => {
    if (!showCandles || !candles.length) return null;
    if (!active) return candles[candles.length - 1];
    const target = selected?.x ?? candles[candles.length - 1].x;
    return candles[nearestCandle(candles, target)] ?? candles[candles.length - 1];
  }, [showCandles, candles, active, selected]);
  const readout = selected ?? points.at(-1);
  const timeFormatter = useMemo(() => new Intl.DateTimeFormat(undefined, {
    month: "short", day: "numeric", hour: "numeric", minute: "2-digit", second: "2-digit",
  }), []);
  const time = (at: string) => timeFormatter.format(new Date(at));
  const text = selected
    ? `${formatRoundedAmount({ atoms: selected.atoms, scale: selected.scale, unit })} ${unit} · ${time(selected.at)}`
    : "Hover, touch, or use arrow keys to explore";
  const line = useMemo(() => stepped ? "" : points.map((p) => `${p.x},${p.y}`).join(" "), [points, stepped]);
  const fmt = (atoms: string, scale: number) => formatRoundedAmount({ atoms, scale, unit });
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
              {showCandles && activeCandle ? (
                <span className="candle-readout">
                  <span>O {fmt(activeCandle.open, activeCandle.scale)}</span>
                  <span>H {fmt(activeCandle.high, activeCandle.scale)}</span>
                  <span>L {fmt(activeCandle.low, activeCandle.scale)}</span>
                  <span>C {fmt(activeCandle.close, activeCandle.scale)}</span>
                </span>
              ) : (
                <time dateTime={readout.at}>{time(readout.at)}</time>
              )}
            </>
          ) : (
            <span>{text}</span>
          )}
        </div>
        {stepped && (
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
        aria-valuemax={Math.max(0, points.length - 1)}
        aria-valuenow={index ?? 0}
        aria-valuetext={
          selected ? text : "Use arrow keys to explore value and time"
        }
        onFocus={() => setActive(points[0]?.at ?? null)}
        onBlur={() => setActive(null)}
        onPointerLeave={(e) => {
          if (e.pointerType !== "touch") setActive(null);
        }}
        onPointerMove={(e) => {
          const r = e.currentTarget.getBoundingClientRect();
          setActive(
            points[nearestObservation(points, (320 * (e.clientX - r.left)) / r.width)]?.at ?? null,
          );
        }}
        onPointerDown={(e) => {
          const r = e.currentTarget.getBoundingClientRect();
          setActive(
            points[nearestObservation(points, (320 * (e.clientX - r.left)) / r.width)]?.at ?? null,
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
          setActive((old) => points[
            e.key === "Home"
              ? 0
              : e.key === "End"
                ? points.length - 1
                : Math.max(
                    0,
                    Math.min(
                      points.length - 1,
                      (observationAtTime(points, old) ?? 0) +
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
                const top = Math.min(c.openY, c.closeY);
                const rawH = Math.abs(c.closeY - c.openY);
                const bodyH = Math.max(1.2, rawH);
                const cls = c.up ? "candle-up" : "candle-down";
                return (
                  <g key={c.at} className={cls}>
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
                      y={rawH < 1.2 ? top - (1.2 - rawH) / 2 : top}
                      width={c.width}
                      height={bodyH}
                      rx="0.6"
                      fill="currentColor"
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
