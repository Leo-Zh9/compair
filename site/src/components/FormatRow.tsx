"use client";

import { useEffect, useRef } from "react";
import { browserFormats } from "@/formats/registry";

// 40 px a second.
const MS_PER_PX = 25;

// The supported suffixes in an endless loop, with a copy that follows the list round. With reduced motion it is a
// plain row that scrolls.
export function FormatRow() {
  const row = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = row.current!;
    const track = el.firstElementChild as HTMLElement;
    const list = track.firstElementChild!;
    const reduced = matchMedia("(prefers-reduced-motion: reduce)");
    const abort = new AbortController();
    const { signal } = abort;
    let loop: Animation | undefined, length = 0;
    let hovered = false, visible = false;
    // Where the pointer that drags the row was last.
    let grip: number | undefined;
    function sync() {
      if (!loop) return;
      loop.updatePlaybackRate(hovered ? .5 : 1);
      if (!visible || grip !== undefined || el.matches(":focus-visible")) loop.pause();
      else loop.play();
    }
    // By hand, either way round the loop.
    function move(px: number) {
      if (loop) loop.currentTime = ((Number(loop.currentTime) + px * MS_PER_PX) % length + length) % length;
    }
    function build() {
      const time = loop ? Number(loop.currentTime) % length : 0;
      loop?.cancel();
      loop = undefined;
      el.toggleAttribute("data-looping", !reduced.matches);
      if (reduced.matches) return;
      el.scrollLeft = 0;
      const width = list.getBoundingClientRect().width;
      length = width * MS_PER_PX;
      loop = track.animate({ transform: ["translateX(0)", `translateX(${-width}px)`] }, { duration: length, iterations: Infinity });
      loop.currentTime = time;
      sync();
    }
    el.addEventListener("pointerenter", e => { hovered = e.pointerType === "mouse"; sync(); }, {signal});
    el.addEventListener("pointerleave", () => { hovered = false; sync(); }, {signal});
    el.addEventListener("pointerdown", e => {
      if (e.button || !loop) return;
      el.setPointerCapture(e.pointerId);
      grip = e.clientX;
      sync();
    }, {signal});
    el.addEventListener("pointermove", e => {
      if (grip === undefined) return;
      move(grip - e.clientX);
      grip = e.clientX;
    }, {signal});
    // Also when a touch turns into a vertical scroll of the page.
    el.addEventListener("lostpointercapture", () => { grip = undefined; sync(); }, {signal});
    el.addEventListener("wheel", e => {
      if (!loop || e.ctrlKey || Math.abs(e.deltaX) <= Math.abs(e.deltaY)) return;
      e.preventDefault();
      move(e.deltaX);
    }, {signal, passive: false});
    el.addEventListener("keydown", e => {
      if (!loop || e.altKey || e.ctrlKey || e.metaKey || (e.key !== "ArrowLeft" && e.key !== "ArrowRight")) return;
      e.preventDefault();
      move(e.key === "ArrowLeft" ? -40 : 40);
      sync();
    }, {signal});
    el.addEventListener("focus", sync, {signal});
    el.addEventListener("blur", sync, {signal});
    reduced.addEventListener("change", build, {signal});
    build();
    const size = new ResizeObserver(build);
    size.observe(list);
    const sight = new IntersectionObserver(entries => {
      visible = entries[entries.length - 1].isIntersecting;
      sync();
    });
    sight.observe(el);
    return () => {
      abort.abort();
      size.disconnect();
      sight.disconnect();
      loop?.cancel();
    };
  }, []);

  return (
    <div ref={row} className="format-suffixes" role="group" tabIndex={0} aria-label="Supported file extensions, scroll horizontally for more">
      <div className="format-track">
        {[false, true].map(copy => (
          <ul key={String(copy)} role="list" aria-hidden={copy || undefined}>
            {browserFormats.flatMap(({ extensions, beta }) => extensions.map(extension => (
              <li key={extension}>.{extension}{beta && <small> Beta</small>}</li>
            )))}
          </ul>
        ))}
      </div>
    </div>
  );
}
