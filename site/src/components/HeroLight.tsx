import type { CSSProperties } from "react";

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

/** A curved band of glass behind the hero, with brush strokes that follow the curve. */
export function HeroLight() {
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
