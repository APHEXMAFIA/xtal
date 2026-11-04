'use client';
import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { SCHOOL_NOTICE, SCHOOL_NOTICE_TITLE } from '@/lib/school-notice';
export function SitePause({ initialPaused, initialClosed = false, initialReopensAt = null, children }:
  { initialPaused: boolean; initialClosed?: boolean; initialReopensAt?: string | null; children: React.ReactNode }) {
  const [paused, setPaused] = useState(initialPaused);
  const [closed, setClosed] = useState({ closed: initialClosed, reopensAt: initialReopensAt });
  useEffect(() => setClosed({ closed: initialClosed, reopensAt: initialReopensAt }), [initialClosed, initialReopensAt]);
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
        if (!stopped) setClosed({ closed: status.closed === true, reopensAt: typeof status.reopensAt === 'string' ? status.reopensAt : null });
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
    // Paused: check once right away, so the owner's own account (and a tab that missed the resume) gets the site back.
    timer = setTimeout(check, paused ? 1000 : 15000);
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
    <div style={{ textAlign: 'center' }}>
      <h1 ref={heading} tabIndex={-1} style={{ margin: 0, fontSize: 'clamp(1.75rem, 5vw, 3rem)', outline: 'none' }}>
        {closed.closed ? 'XTAL is closed during school hours' : 'XTAL is paused'}
      </h1>
      {closed.closed && <p style={{ margin: '12px 0 0', fontSize: '1.125rem' }}>{closedNote(closed.reopensAt)}</p>}
      {closed.closed && (
        <section aria-label={SCHOOL_NOTICE_TITLE} style={{ maxWidth: 560, margin: '28px auto 0', textAlign: 'left', lineHeight: 1.5 }}>
          <h2 style={{ fontSize: '1.125rem', margin: '0 0 8px' }}>{SCHOOL_NOTICE_TITLE}</h2>
          {SCHOOL_NOTICE.map((line) => <p key={line} style={{ margin: '0 0 10px' }}>{line}</p>)}
        </section>
      )}
    </div>
  </main>;
}

/** "Back at 2:15 PM." in the reader's local time, or a plain line when the time is unknown. */
export function closedNote(reopensAt: string | null): string {
  const at = reopensAt ? Date.parse(reopensAt) : NaN;
  if (Number.isNaN(at)) return 'Back after school.';
  return `Back at ${new Date(at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}.`;
}
