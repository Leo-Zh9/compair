"use client";

import { useEffect, type CSSProperties } from "react";

// Fixed sequence, so every build draws the same strokes.
function sequence(seed: number) {
  let state = seed;
  return (min: number, max: number) => {
    state = (state * 48271) % 2147483647;
    return Number((min + (state / 2147483647) * (max - min)).toFixed(2));
  };
}

const next = sequence(7);
const strokes = Array.from({ length: 150 }, (_, index) => {
  const bright = index % 15 === 0;
  return {
    "--out": next(-2, 20),
    strokeDasharray: `0 ${next(5, 95)} ${bright ? next(10, 26) : next(4, 40)} 360`,
    strokeWidth: bright ? next(1.2, 2) : next(0.5, 1.6),
    strokeOpacity: bright ? next(0.6, 0.9) : next(0.08, 0.4),
  } as CSSProperties;
});

/** Rests the lights of the page if it is slow with them, as without a graphics chip. */
function restWhenSlow() {
  const page = document.documentElement;
  let start = 0, frames = 0, checks = 0, request = 0;
  const again = () => { start = 0; };
  const count = (now: number) => {
    if (!start) [start, frames] = [now, 0];
    else if (frames++, now - start > 1500) {
      if (frames / (now - start) < 0.024) return void (page.dataset.still = "");
      if (++checks === 4) return;
      start = 0;
    }
    request = requestAnimationFrame(count);
  };
  // Loading is slow on every computer.
  const loaded = setTimeout(() => { request = requestAnimationFrame(count); }, 2000);
  // A hidden page has no frames.
  document.addEventListener("visibilitychange", again);
  return () => {
    clearTimeout(loaded);
    cancelAnimationFrame(request);
    document.removeEventListener("visibilitychange", again);
    delete page.dataset.still;
  };
}

/** A curved band of glass behind the hero, with brush strokes that follow the curve. */
export function HeroLight() {
  useEffect(restWhenSlow, []);
  return (
    <div className="pitch-light" aria-hidden="true">
      <div className="pitch-glass">
        <svg>
          {strokes.map((style, index) => <circle key={index} pathLength={360} style={style} />)}
        </svg>
      </div>
    </div>
  );
}
