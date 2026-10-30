"use client";
// Local synthetic review only. Writes aggregate timings to DOM, never account data or telemetry.
import { Profiler, useEffect, useRef, type ReactNode, type ProfilerOnRenderCallback } from "react";
export function PerformanceReview({ children }: { children: ReactNode }) {
  const output = useRef<HTMLOutputElement>(null);
  const metrics = useRef({ commits: 0, mounts: 0, totalMs: 0, maxMs: 0, longTasks: 0, longTaskMs: 0, layoutShift: 0 });
  const publish = () => { if (output.current) output.current.textContent = JSON.stringify(metrics.current); };
  useEffect(() => {
    const observers: PerformanceObserver[] = [];
    if (output.current) output.current.dataset.supportedEntries = PerformanceObserver.supportedEntryTypes.join(",");
    for (const type of ["longtask", "layout-shift"]) {
      if (!PerformanceObserver.supportedEntryTypes.includes(type)) continue;
      const observer = new PerformanceObserver(list => {
        for (const entry of list.getEntries()) {
          if (type === "longtask") { metrics.current.longTasks++; metrics.current.longTaskMs += entry.duration; }
          else {
            const shift = entry as PerformanceEntry & { value: number; hadRecentInput: boolean };
            if (!shift.hadRecentInput) metrics.current.layoutShift += shift.value;
          }
        }
        publish();
      });
      observer.observe({ type }); observers.push(observer);
    }
    return () => observers.forEach(observer => observer.disconnect());
  }, []);
  const record: ProfilerOnRenderCallback = (_id, phase, duration) => {
    const m = metrics.current;
    m.commits++; m.mounts += Number(phase === "mount"); m.totalMs += duration; m.maxMs = Math.max(m.maxMs, duration);
    publish();
  };
  return <><div className="review-profiler"><button onClick={() => {
    metrics.current = { commits: 0, mounts: 0, totalMs: 0, maxMs: 0, longTasks: 0, longTaskMs: 0, layoutShift: 0 }; publish();
  }}>Reset measurements</button><output id="performance-review" aria-live="off" ref={output}/></div>
  <Profiler id="synthetic-review" onRender={record}>{children}</Profiler></>;
}
