"use client";
import { useEffect, useRef, useState } from "react";
const clips = ["/media/sign-in-brand.mp4", "/media/sign-in-promo.mp4"];
/** Promotional media is separate from authentication and never reads form fields. */
export function SignInVideo() {
  const video = useRef<HTMLVideoElement>(null),
    container = useRef<HTMLElement>(null),
    manual = useRef(false);
  const [clip, setClip] = useState(0),
    [wanted, setWanted] = useState(false),
    [playing, setPlaying] = useState(false),
    [visible, setVisible] = useState(false),
    [pageVisible, setPageVisible] = useState(true),
    [error, setError] = useState(false);
  useEffect(() => {
    const motion = window.matchMedia("(prefers-reduced-motion: reduce)");
    const preference = () => {
      if (motion.matches) {
        setWanted(false);
        manual.current = false;
      } else if (!manual.current) setWanted(true);
    };
    preference();
    motion.addEventListener("change", preference);
    const visibility = () => setPageVisible(!document.hidden);
    visibility();
    document.addEventListener("visibilitychange", visibility);
    const observer = new IntersectionObserver(
      (entries) => setVisible(entries.some((entry) => entry.isIntersecting)),
      { threshold: 0.1 },
    );
    observer.observe(container.current!);
    return () => {
      motion.removeEventListener("change", preference);
      document.removeEventListener("visibilitychange", visibility);
      observer.disconnect();
    };
  }, []);
  useEffect(() => {
    const element = video.current!;
    let cancelled = false;
    if (wanted && visible && pageVisible) {
      element.muted = true;
      void element.play().catch((reason) => {
        if (!cancelled && reason?.name !== "AbortError") setWanted(false);
      });
    } else element.pause();
    return () => {
      cancelled = true;
      element.pause();
    };
  }, [clip, wanted, visible, pageVisible]);
  return (
    <section ref={container} className="sign-in-media" aria-label="XTAL videos">
      <div className="sign-in-video-frame">
        <video
          ref={video}
          data-testid="sign-in-video"
          src={clips[clip]}
          poster="/media/sign-in-poster.jpg"
          muted
          playsInline
          preload="metadata"
          aria-label="XTAL brand and promotional videos"
          onPlay={() => setPlaying(true)}
          onPause={() => setPlaying(false)}
          onEnded={() => {
            setError(false);
            setClip((index) => (index + 1) % clips.length);
          }}
          onError={() => {
            setError(true);
            setWanted(false);
          }}
        />
      </div>
      <div className="sign-in-video-controls">
        <button
          type="button"
          className="text-button"
          onClick={() => {
            manual.current = true;
            if (error) {
              setError(false);
              video.current?.load();
              setWanted(true);
            } else setWanted((value) => !value);
          }}
          aria-label={
            error ? "Retry video" : playing ? "Pause video" : "Play video"
          }
        >
          {error ? "Retry video" : playing ? "Pause video" : "Play video"}
        </button>
        {error && (
          <span role="status">Video unavailable. You can still sign in.</span>
        )}
      </div>
    </section>
  );
}
