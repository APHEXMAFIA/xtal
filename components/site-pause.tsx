'use client';
import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
export function SitePause({ initialPaused, children }: { initialPaused: boolean; children: React.ReactNode }) {
  const [paused, setPaused] = useState(initialPaused);
  const heading = useRef<HTMLHeadingElement>(null);
  const router = useRouter();
  useEffect(() => setPaused(initialPaused), [initialPaused]);
  useEffect(() => { if (paused) heading.current?.focus(); }, [paused]);
  useEffect(() => {
    let stopped = false, pending = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let request: AbortController | undefined;
    async function check() {
      if (stopped || pending || document.hidden) return;
      clearTimeout(timer); pending = true;
      request = new AbortController();
      const timeout = setTimeout(() => request?.abort(), 5000);
      try {
        const response = await fetch('/api/site-status', { cache: 'no-store', signal: request.signal });
        const status = response.ok ? await response.json() : { paused: true };
        const next = status.paused !== false;
        if (!stopped && next !== paused) {
          if (next) setPaused(true);
          router.refresh();
        }
      } catch {
        if (!stopped && !document.hidden && !paused) { setPaused(true); router.refresh(); }
      } finally {
        clearTimeout(timeout); pending = false;
        if (!stopped && !document.hidden) timer = setTimeout(check, paused ? 60000 : 15000);
      }
    }
    function visibility() { clearTimeout(timer); if (document.hidden) request?.abort(); else void check(); }
    timer = setTimeout(check, paused ? 60000 : 15000);
    document.addEventListener('visibilitychange', visibility);
    window.addEventListener('focus', check);
    return () => {
      stopped = true; clearTimeout(timer); request?.abort();
      document.removeEventListener('visibilitychange', visibility);
      window.removeEventListener('focus', check);
    };
  }, [paused, router]);
  if (!paused) return children;
  return <main style={{ minHeight: '100dvh', display: 'grid', placeItems: 'center', padding: 24, background: '#fff', color: '#111' }}>
    <h1 ref={heading} tabIndex={-1} style={{ margin: 0, textAlign: 'center', fontSize: 'clamp(1.75rem, 5vw, 3rem)', outline: 'none' }}>XTAL is paused</h1>
  </main>;
}
