"use client";

import { useEffect, useRef, useState } from "react";
import { asset } from "@/lib/paths";

export function Orbit() {
  const ref = useRef<HTMLVideoElement>(null);
  const [playing, setPlaying] = useState(false);
  useEffect(() => {
    const video = ref.current!;
    const connection = (navigator as Navigator & { connection?: { saveData?: boolean } }).connection;
    const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (!reduceMotion && !connection?.saveData) video.play().catch(() => {});
    return () => video.pause();
  }, []);
  return (
    <figure className="relative mx-auto w-full max-w-[min(74svh,760px)]">
      <div className="orbit-frame relative isolate aspect-square overflow-hidden border border-line-strong bg-black">
        <video ref={ref} loop muted playsInline preload="none" poster={asset("/images/orbit.jpg")}
          src={asset("/media-orbit.mp4")} className="aspect-square w-full"
          aria-label="A gantry assembly rotates, showing the carriage plates and the added cable guide."
          onPlay={() => setPlaying(true)} onPause={() => setPlaying(false)} />
        <div className="pointer-events-none absolute inset-x-4 top-4 flex items-center justify-between text-[10px] font-medium tracking-[.16em] text-white sm:inset-x-6 sm:top-6 sm:text-xs">
          <span>GANTRY / R1 <span className="mx-1 text-muted">→</span> R2</span>
          <span className="border border-white/40 px-2 py-1 tracking-[.12em]">4 CHANGES</span>
        </div>
        <div className="orbit-scan pointer-events-none absolute inset-y-0 left-0 w-px bg-white/35 shadow-[0_0_18px_2px_rgba(255,255,255,.2)]" aria-hidden="true" />
        <div className="absolute inset-x-0 bottom-0 grid grid-cols-2 border-t border-white/20 bg-black/70 backdrop-blur-sm sm:grid-cols-4">
          <div className="orbit-change border-b border-r border-white/15 px-3 py-2.5 sm:border-b-0 sm:px-4 sm:py-3">
            <span className="block text-[9px] tracking-[.16em] text-faint sm:text-[10px]">GEOMETRY</span>
            <span className="mt-1 block text-xs font-medium text-white sm:text-sm">Opening +26 mm</span>
          </div>
          <div className="orbit-change border-b border-white/15 px-3 py-2.5 sm:border-b-0 sm:border-r sm:px-4 sm:py-3">
            <span className="block text-[9px] tracking-[.16em] text-faint sm:text-[10px]">PLACEMENT</span>
            <span className="mt-1 block text-xs font-medium text-white sm:text-sm">Carriage +70 mm</span>
          </div>
          <div className="orbit-change border-r border-white/15 px-3 py-2.5 sm:px-4 sm:py-3">
            <span className="block text-[9px] tracking-[.16em] text-faint sm:text-[10px]">PARTS</span>
            <span className="mt-1 block text-xs font-medium text-white sm:text-sm">Cable guide +1</span>
          </div>
          <div className="orbit-change px-3 py-2.5 sm:px-4 sm:py-3">
            <span className="block text-[9px] tracking-[.16em] text-faint sm:text-[10px]">QUANTITY</span>
            <span className="mt-1 block text-xs font-medium text-white sm:text-sm">Support −1</span>
          </div>
        </div>
      </div>
      <figcaption className="flex items-center justify-between border-x border-b border-line-strong px-3 py-1.5 text-xs text-muted sm:px-5">
        <span>Designed sample · dimensions shown</span>
        <button className="grid size-9 cursor-pointer place-items-center text-white transition-colors hover:bg-white hover:text-black"
          aria-label={playing ? "Pause sample animation" : "Play sample animation"}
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
      <button type="button" className="flex cursor-pointer items-center gap-1.5 whitespace-nowrap text-xs font-medium text-fg hover:text-muted sm:gap-2 sm:text-sm"
        onClick={() => {
          dialog.current?.showModal();
          if (video.current) {
            video.current.currentTime = 0;
            video.current.play().catch(() => {});
          }
        }}>
        <svg viewBox="0 0 20 20" className="size-4 sm:size-[18px]" fill="none" aria-hidden="true">
          <circle cx="10" cy="10" r="9" stroke="currentColor" />
          <path fill="currentColor" d="M8 6.5v7l5-3.5z" />
        </svg>
        Watch demo
      </button>
      <dialog ref={dialog} aria-label="Review a STEP assembly" className="m-auto w-[94vw] max-w-5xl rounded-lg border border-line-strong bg-bg text-fg"
        onClose={() => video.current?.pause()} onClick={e => { if (e.target === dialog.current) dialog.current.close(); }}>
        <div className="flex items-center justify-between px-4 py-2 text-sm">
          <span className="mr-auto">Gantry review · 38 s</span>
          <a className="btn btn-ghost" href={asset("/media/review.mp4")} download="datum-step-review.mp4">
            Download
          </a>
          <button className="btn btn-ghost" onClick={() => dialog.current?.close()} aria-label="Close demo">Close ×</button>
        </div>
        <video ref={video} className="aspect-video max-h-[75svh] w-full" controls playsInline preload="none"
          src={asset("/media/review.mp4")} aria-label="Reviewing shape, placement, parts and quantities in a gantry revision"
          aria-describedby="demo-description">
          <track kind="captions" srcLang="en" label="English" src={asset("/review.vtt")} />
        </video>
        <p id="demo-description" className="sr-only">
          Two carriage plates gain a 26 millimetre opening. A carriage moves 70 millimetres.
          A cable guide is added and one support is removed. Check quantities, hide unchanged parts and share the view.
        </p>
      </dialog>
    </>
  );
}
