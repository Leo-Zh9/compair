"use client";

import { type CSSProperties, useEffect, useRef, useState } from "react";
import { asset } from "@/lib/paths";
import { sampleByName } from "@/lib/samples";
import { DEFAULT_SAMPLE } from "@/lib/site";

const sample = sampleByName(DEFAULT_SAMPLE);
const clamp = (x: number, low: number, high: number) => Math.min(high, Math.max(low, x));
// Yaw, pitch and zoom of the camera of the still renders.
const rest = [0, 0, 1];
// The length of a wipe in milliseconds.
const WIPE = 560;

// Strokes of the light on the rim, in percent of the way round. The longer ones reach further both ways, so together they fade at both ends.
const tails = Array.from({ length: 32 }, (_, index) => 0.75 * (index + 1));

export function Revision() {
  const [after, setAfter] = useState(true);
  const [mode, setMode] = useState<"loading" | "interactive" | "static">("loading");
  const drawing = useRef<HTMLDivElement>(null);
  const refresh = useRef<() => void>(() => {});
  const resetView = useRef<() => void>(() => {});
  const toggle = useRef<HTMLDivElement>(null);
  const resetButton = useRef<HTMLButtonElement>(null);
  useEffect(() => { refresh.current(); }, [after]);

  useEffect(() => {
    const root = drawing.current!;
    const canvas = root.querySelector("canvas")!;
    const abort = new AbortController();
    const { signal } = abort;
    const reduced = matchMedia("(prefers-reduced-motion: reduce)");
    // Where the camera is and where it is heading.
    const pose = [...rest];
    let target = [...rest];
    let frame = 0, previous = 0;
    // The wipe: where it started, its speed there, how far it is in time, and where it ends.
    let goal = root.dataset.after === "true" ? 1 : 0;
    let from = goal, speed = 0, time = 1;
    const touches = new Map<number, [number, number]>();
    let draw: Awaited<ReturnType<typeof import("@/lib/assembly").prepareAssembly>>;
    function place(t: number) {
      return from + (goal - from) * t**3 * (10 - 15*t + 6*t**2) + speed * t * (1-t)**3 * (1 + 3*t);
    }
    function update(now: number) {
      frame = 0;
      const elapsed = Math.max(0, Math.min(90, now - previous));
      previous = now;
      const ease = reduced.matches ? 1 : 1 - Math.exp(-elapsed / 54);
      for (let i = 0; i < 3; i++) {
        const d = target[i] - pose[i];
        pose[i] = Math.abs(d) < .001 ? target[i] : pose[i] + d * ease;
      }
      const [yaw, pitch, zoom] = pose;
      const revision = root.dataset.after === "true" ? 1 : 0;
      if (revision !== goal) {
        // Switched midway, it slows down and turns round without a jolt.
        const still = 1 - time;
        [from, speed] = [place(time), still**2 * ((goal - from) * 30 * time**2 + speed * (1 + 2*time - 15*time**2))];
        goal = revision;
        time = 0;
      }
      time = reduced.matches ? 1 : Math.min(1, time + elapsed / WIPE);
      // The line crosses the whole frame, the model is centered in it and is cut where the line is.
      const cut = time === 1 ? goal : .5 + (place(time) - .5) * root.parentElement!.clientWidth / root.clientWidth;
      root.style.setProperty("--wipe", `${cut * 100}%`);
      root.toggleAttribute("data-wiping", time < 1);
      const c = Math.cos(yaw), s = Math.sin(yaw), a = Math.cos(pitch), b = Math.sin(pitch);
      draw?.(cut, [c,b*s,-a*s, 0,a,b, s,-b*c,a*c], zoom);
      if (time < 1 || pose.some((n,i) => n !== target[i])) {
        frame = requestAnimationFrame(update);
      }
    }
    function invalidate() {
      if (!frame) {
        previous = performance.now();
        frame = requestAnimationFrame(update);
      }
    }
    refresh.current = invalidate;
    function move(x = 0, y = 0, z = 0) {
      target = [target[0]+x, clamp(target[1]+y, -.5, .5), clamp(target[2]+z, .9, 1.12)];
      invalidate();
    }
    // Back to the front, the nearest way round.
    function reset() {
      const turn = 2 * Math.PI;
      target = [Math.round(pose[0] / turn) * turn, rest[1], rest[2]];
      invalidate();
    }
    resetView.current = reset;
    function distance() {
      const [a,b] = [...touches.values()];
      return Math.hypot(a[0]-b[0], a[1]-b[1]);
    }
    canvas.addEventListener("pointerdown", e => {
      if (e.button || !draw) return;
      canvas.setPointerCapture(e.pointerId);
      touches.set(e.pointerId, [e.clientX, e.clientY]);
      target = [...pose];
    }, {signal});
    canvas.addEventListener("lostpointercapture", e => touches.delete(e.pointerId), {signal});
    canvas.addEventListener("pointermove", e => {
      const last = touches.get(e.pointerId);
      if (!last) return;
      const span = touches.size === 2 ? distance() : 0;
      touches.set(e.pointerId, [e.clientX, e.clientY]);
      if (span) move(0, 0, (distance()-span) / 380);
      else {
        // The model follows the hand without easing.
        const x = (e.clientX-last[0]) * .008;
        pose[0] += x;
        move(x, (e.clientY-last[1]) * .005);
      }
    }, {signal});
    canvas.addEventListener("wheel", e => {
      if (!draw || !canvas.matches(":focus") || e.ctrlKey) return;
      if (e.deltaY > 0 ? target[2] <= .9 : target[2] >= 1.12) return;
      e.preventDefault();
      move(0, 0, -Math.sign(e.deltaY) * .035);
    }, {signal, passive:false});
    canvas.addEventListener("dblclick", reset, {signal});
    canvas.addEventListener("keydown", e => {
      if (!draw || e.ctrlKey || e.metaKey) return;
      switch (e.key) {
        case "ArrowLeft": move(-.2); break;
        case "ArrowRight": move(.2); break;
        case "ArrowUp": move(0,-.07); break;
        case "ArrowDown": move(0,.07); break;
        case "+": case "=": move(0,0,.05); break;
        case "-": move(0,0,-.05); break;
        case "Escape": case "Home": reset(); break;
        default: return;
      }
      e.preventDefault();
    }, {signal});
    const size = new ResizeObserver(() => {
      const n = Math.min(1600, Math.round(canvas.clientWidth * devicePixelRatio));
      if (canvas.width === n) return;
      canvas.width = canvas.height = n;
      // Now, since the new size has cleared the canvas.
      cancelAnimationFrame(frame);
      update(performance.now());
    });
    size.observe(canvas);
    function fallback() {
      draw = undefined;
      root.removeAttribute("data-ready");
      if (document.activeElement === canvas || document.activeElement === resetButton.current) {
        toggle.current?.querySelector<HTMLButtonElement>('[aria-pressed="true"]')?.focus();
      }
      setMode("static");
      target = [...rest];
      pose.splice(0, 3, ...rest);
      invalidate();
    }
    reduced.addEventListener("change", invalidate, { signal });
    canvas.addEventListener("webglcontextlost", fallback, {signal});
    const timer = window.setTimeout(async () => {
      try {
        const { prepareAssembly } = await import("@/lib/assembly");
        if (signal.aborted) return;
        draw = await prepareAssembly(canvas, signal);
        if (signal.aborted) return;
        if (!draw) { fallback(); return; }
        setMode("interactive");
        root.setAttribute("data-ready", "");
        invalidate();
      } catch {
        // The two still renders remain usable offline or without WebGL.
        if (!signal.aborted) fallback();
      }
    }, 300);
    return () => {
      abort.abort();
      clearTimeout(timer);
      cancelAnimationFrame(frame);
      size.disconnect();
    };
  }, []);

  return (
    <figure className="assembly" aria-labelledby="jubilee-preview-title" aria-describedby="jubilee-preview-description">
      <p className="assembly-description" id="jubilee-preview-description">The hotend fan changes position and orientation between the two revisions. Switch between Before and After to compare them.</p>
      <div className="assembly-stage">
        <div className="assembly-title" id="jubilee-preview-title">
          <span>Jubilee extruder</span>
        </div>
        <div className="assembly-controls">
          <span role="status" className="assembly-hint">
            {mode === "static" ? "Static preview" : mode === "loading" ? "Loading preview…" : null}
          </span>
          {mode === "interactive" && (
            <button ref={resetButton} type="button" className="assembly-reset" aria-label="Reset view" title="Reset view" onClick={() => resetView.current()}>
              <svg aria-hidden="true" width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
                <path d="M3 6a5.2 5.2 0 1 1 .5 5M3 2.8V6h3.3" />
              </svg>
            </button>
          )}
        </div>
        <div className="drawing" data-after={after} ref={drawing}>
          <img src={asset("/media/jubilee-base.webp")} alt="Before: Jubilee extruder with the fan in its original position" aria-hidden={mode === "interactive" || after} width="1440" height="1440" fetchPriority="low" />
          <img src={asset("/media/jubilee-head.webp")} alt="After: Jubilee extruder with the fan relocated and turned" aria-hidden={mode === "interactive" || !after} width="1440" height="1440" fetchPriority="high" />
          <canvas
            tabIndex={mode === "interactive" ? 0 : -1}
            aria-hidden={mode !== "interactive" ? true : undefined}
            aria-describedby="jubilee-preview-description"
            aria-label="Jubilee extruder. Drag or use arrow keys to rotate. Click and scroll, pinch or use plus and minus to zoom. Double-click or press Escape to reset."
          />
          <div className="revision-wipe" aria-hidden="true" />
        </div>
        <div ref={toggle} className="revision-toggle" role="group" aria-label="Jubilee extruder revision">
          <button type="button" aria-pressed={!after} onClick={() => setAfter(false)}>Before</button>
          <button type="button" aria-pressed={after} onClick={() => setAfter(true)}>After</button>
        </div>
      </div>
      <figcaption>
        <a className="assembly-review-link" href={asset("/studio/") + "?sample=" + DEFAULT_SAMPLE}>Open this review <span aria-hidden="true">↗</span></a>
        <small>
          <a href={"https://github.com/" + sample.repo}>Machine Agency</a> · <a href={sample.license_url}>CC BY 4.0</a> · Adapted
        </small>
      </figcaption>
      <svg className="assembly-rim" aria-hidden="true">
        <rect />
        {tails.map((tail) => <rect key={tail} pathLength={100} strokeDasharray={`${1.25 * tail} ${100 - 1.25 * tail}`} style={{ "--tail": tail } as CSSProperties} />)}
      </svg>
    </figure>
  );
}
