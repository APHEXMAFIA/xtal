"use client";
import { memo, useEffect, useMemo, useRef, useState } from "react";
import type { ChartObservation } from "@/lib/chart-display";
import { browserFrames, pricePaths, tweenLatest } from "@/lib/price-chart";
import { useInterfacePreferences } from "./preferences-provider";
export const PriceGraphic = memo(function PriceGraphic({ points }: {
    points: ChartObservation[];
}) {
    const previous = useRef<ChartObservation[]>([]), [rendered, setRendered] = useState(points);
    const { preferences } = useInterfacePreferences();
    useEffect(() => {
        const media = window.matchMedia("(prefers-reduced-motion: reduce)");
        let cancel = () => { };
        const update = () => { cancel(); cancel = tweenLatest(previous.current, points, preferences.motion === "reduce" || media.matches || document.hidden, browserFrames, setRendered); previous.current = points; };
        const stop = () => { if (document.hidden) {
            cancel();
            setRendered(points);
        } };
        update();
        media.addEventListener("change", update);
        document.addEventListener("visibilitychange", stop);
        return () => { cancel(); media.removeEventListener("change", update); document.removeEventListener("visibilitychange", stop); };
    }, [points, preferences.motion]);
    const path = useMemo(() => pricePaths(rendered), [rendered]);
    return <><path d={path.solid} fill="none" stroke="currentColor" strokeWidth="1.7" vectorEffect="non-scaling-stroke"/>
    {path.dashed && <path d={path.dashed} fill="none" stroke="currentColor" strokeWidth="1.7" strokeDasharray="4 4" vectorEffect="non-scaling-stroke"><title>While everyone was away</title></path>}</>;
});
