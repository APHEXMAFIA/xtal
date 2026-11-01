"use client";
import { memo, useMemo } from "react";
import type { ChartObservation } from "@/lib/chart-display";
import { pricePaths } from "@/lib/price-chart";
export const PriceGraphic = memo(function PriceGraphic({ points }: {
    points: ChartObservation[];
}) {
    // Render the same recorded endpoint as the percentage in this React commit.
    // No intermediate price geometry, delayed state or movement interpolation.
    const path = useMemo(() => pricePaths(points), [points]);
    return <><path d={path.solid} fill="none" stroke="currentColor" strokeWidth="1.7" vectorEffect="non-scaling-stroke"/>
    {path.dashed && <path d={path.dashed} fill="none" stroke="currentColor" strokeWidth="1.7" strokeDasharray="4 4" vectorEffect="non-scaling-stroke"><title>While everyone was away</title></path>}</>;
});
