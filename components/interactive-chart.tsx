"use client";
import { useId, useMemo, useState } from "react";
import { formatRoundedAmount } from "@/lib/format";
import { nearestObservation, observationAtTime, type ChartObservation } from "@/lib/chart-display";
import { PriceGraphic } from "./price-graphic";
import type { LineMark } from "@/lib/price-lines";
export function InteractiveChart({
  points,
  label,
  unit = "XT",
  direction = "neutral",
  stepped = false,
  marks,
  note,
}: {
  points: ChartObservation[];
  label: string;
  unit?: string;
  direction?: string;
  stepped?: boolean;
  /** Open price lines, already placed on this chart's scale. Drawn over the plot without taking pointer events. */
  marks?: LineMark[];
  note?: string;
}) {
  const id = useId().replace(/:/g, ""),
    [active, setActive] = useState<string | null>(null);
  const index = observationAtTime(points, active),
    selected = index === null ? null : points[index];
  const readout = selected ?? points.at(-1);
  const timeFormatter = useMemo(() => new Intl.DateTimeFormat(undefined, {
    month: "short", day: "numeric", hour: "numeric", minute: "2-digit", second: "2-digit",
  }), []);
  const time = (at: string) => timeFormatter.format(new Date(at));
  const text = selected
    ? `${formatRoundedAmount({ atoms: selected.atoms, scale: selected.scale, unit })} ${unit} · ${time(selected.at)}`
    : "Hover, touch, or use arrow keys to explore";
  const line = useMemo(() => stepped ? "" : points.map((p) => `${p.x},${p.y}`).join(" "), [points, stepped]);
  return (
    <div className={`interactive-chart ${direction}`}>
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
          </>
        ) : (
          <span>{text}</span>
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
          {stepped ? <PriceGraphic points={points}/> : <polyline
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
        {marks?.map((m) => (
          <span key={m.id} className={`chart-price-line ${m.kind}`} style={{ top: `${(m.y / 80) * 100}%` }} aria-hidden="true">
            <span style={{ left: `${m.column * 34}%` }}>{m.label}</span>
          </span>
        ))}
        {readout && <span className="chart-selected-dot" aria-hidden="true" style={{left:`${readout.x / 320 * 100}%`,top:`${readout.y / 80 * 100}%`}} />}
        </div>
      </div>
      {note && <p className="chart-line-note">{note}</p>}
    </div>
  );
}
