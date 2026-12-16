"use client";

import { useEffect, useRef, useState } from "react";
import { asset } from "@/lib/paths";

export function Orbit() {
  const ref = useRef<HTMLVideoElement>(null);
  const [playing, setPlaying] = useState(false);
  useEffect(() => {
    const video = ref.current!;
    if (!window.matchMedia("(prefers-reduced-motion: reduce)").matches) video.play().catch(() => {});
    return () => video.pause();
  }, []);
  return (
    <figure className="relative mx-auto w-full max-w-[min(68svh,620px)]">
      <video ref={ref} loop muted playsInline preload="none" poster={asset("/images/orbit.jpg")}
        src={asset("/media-orbit.mp4")} className="aspect-square w-full"
        aria-label="The Clockwork2 assembly rotates, revealing the reshaped latch in orange."
        onPlay={() => setPlaying(true)} onPause={() => setPlaying(false)} />
      <figcaption className="flex items-center justify-center gap-3 text-xs text-muted">
        <span className="inline-block size-2 rounded-full bg-reshaped" />
        <span>Clockwork2 &nbsp; / &nbsp; Latch</span>
        <button className="grid size-9 cursor-pointer place-items-center rounded-full hover:bg-hover hover:text-fg"
          aria-label={playing ? "Pause animation" : "Play animation"}
          onClick={() => playing ? ref.current?.pause() : ref.current?.play().catch(() => {})}>
          <svg viewBox="0 0 16 16" className="size-3" fill="currentColor" aria-hidden="true">
            <path d={playing ? "M3 1h3v14H3zm7 0h3v14h-3z" : "M3 1v14l11-7z"} />
          </svg>
        </button>
      </figcaption>
    </figure>
  );
}

export function Walkthrough() {
  const dialog = useRef<HTMLDialogElement>(null);
  const video = useRef<HTMLVideoElement>(null);
  return (
    <>
      <button type="button" className="flex cursor-pointer items-center gap-2 text-sm font-medium text-fg hover:text-muted"
        onClick={() => {
          dialog.current?.showModal();
          if (video.current) {
            video.current.currentTime = 0;
            video.current.play().catch(() => {});
          }
        }}>
        <svg viewBox="0 0 20 20" className="size-[18px]" fill="none" aria-hidden="true">
          <circle cx="10" cy="10" r="9" stroke="currentColor" />
          <path fill="currentColor" d="M8 6.5v7l5-3.5z" />
        </svg>
        Watch demo
      </button>
      <dialog ref={dialog} aria-label="Review a STEP assembly" className="m-auto w-[94vw] max-w-5xl rounded-lg border border-line-strong bg-bg text-fg"
        onClose={() => video.current?.pause()} onClick={e => { if (e.target === dialog.current) dialog.current.close(); }}>
        <div className="flex items-center justify-between px-4 py-2 text-sm">
          <span>Review a STEP assembly</span>
          <button className="btn btn-ghost" onClick={() => dialog.current?.close()} aria-label="Close demo">Close ×</button>
        </div>
        <video ref={video} className="max-h-[75svh] w-full" controls muted playsInline preload="none"
          src={asset("/media/review.mp4")} aria-label="Select the latch, isolate it, compare revisions and restore the full assembly." />
      </dialog>
    </>
  );
}
