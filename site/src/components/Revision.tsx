"use client";

import { useEffect, useRef, useState } from "react";
import { asset } from "@/lib/paths";
import { sampleByName } from "@/lib/samples";
import { DEFAULT_SAMPLE } from "@/lib/site";

const sample = sampleByName(DEFAULT_SAMPLE);
const clamp = (x: number, low: number, high: number) => Math.min(high, Math.max(low, x));
// Yaw, pitch and zoom of the camera of the still renders.
const rest = [0, 0, 1];
// Radians per millisecond of the turntable, one turn in 30 seconds, and the length of a wipe.
const TURN = 2 * Math.PI / 30000;
const WIPE = 360;

export function Revision() {
  const [after, setAfter] = useState(true);
  const [paused, setPaused] = useState(false);
  const [reducedMotion, setReducedMotion] = useState(false);
  const pauseRequested = useRef(false);
  const [mode, setMode] = useState<"loading" | "interactive" | "static">("loading");
  const drawing = useRef<HTMLDivElement>(null);
  const refresh = useRef<() => void>(() => {});
  const resetView = useRef<() => void>(() => {});
  const toggle = useRef<HTMLDivElement>(null);
  const turnButton = useRef<HTMLButtonElement>(null);
  const resetButton = useRef<HTMLButtonElement>(null);
  useEffect(() => { refresh.current(); }, [after]);
  useEffect(() => { pauseRequested.current = paused; refresh.current(); }, [paused]);

  useEffect(() => {
    const root = drawing.current!;
    const canvas = root.querySelector("canvas")!;
    const card = root.closest(".assembly") as HTMLElement;
    const abort = new AbortController();
    const { signal } = abort;
    const reduced = matchMedia("(prefers-reduced-motion: reduce)");
    let observedReduced = reduced.matches;
    // Where the camera is and where it is heading. The turntable moves both, so a nudge still arrives.
    const pose = [...rest];
    let target = [...rest];
    let frame = 0, previous = 0, speed = 0;
    let progress = root.dataset.after === "true" ? 1 : 0;
    let hovered = false, visible = true;
    const touches = new Map<number, [number, number]>();
    let draw: Awaited<ReturnType<typeof import("@/lib/assembly").prepareAssembly>>;
    function update(now: number) {
      frame = 0;
      const elapsed = Math.max(0, Math.min(90, now - previous));
      previous = now;
      // The query can change before its event is delivered. Keep the control in sync with the renderer.
      if (reduced.matches !== observedReduced) syncMotionPreference();
      // A hand or the keyboard holds the model still.
      const held = touches.size > 0 || pauseRequested.current || card.querySelector(":focus-visible") !== null;
      const cruise = !draw || held || reduced.matches ? 0 : hovered ? TURN / 2 : TURN;
      speed = held || reduced.matches ? 0 : speed + (cruise - speed) * (1 - Math.exp(-elapsed / 200));
      pose[0] += speed * elapsed;
      target[0] += speed * elapsed;
      const ease = reduced.matches ? 1 : 1 - Math.exp(-elapsed / 54);
      for (let i = 0; i < 3; i++) {
        const d = target[i] - pose[i];
        pose[i] = Math.abs(d) < .001 ? target[i] : pose[i] + d * ease;
      }
      const [yaw, pitch, zoom] = pose;
      const revision = root.dataset.after === "true" ? 1 : 0;
      const step = reduced.matches ? 1 : elapsed / WIPE;
      progress = revision === 1 ? Math.min(1, progress + step) : Math.max(0, progress - step);
      const reveal = progress * progress * (3 - 2 * progress);
      root.style.setProperty("--wipe", `${reveal * 100}%`);
      root.toggleAttribute("data-wiping", progress > 0 && progress < 1);
      const c = Math.cos(yaw), s = Math.sin(yaw), a = Math.cos(pitch), b = Math.sin(pitch);
      draw?.(reveal, [c,b*s,-a*s, 0,a,b, s,-b*c,a*c], zoom);
      if (visible && (cruise || progress !== revision || pose.some((n,i) => n !== target[i]))) {
        frame = requestAnimationFrame(update);
      }
    }
    function invalidate() {
      if (visible && !frame) {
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
      invalidate();
    }, {signal});
    canvas.addEventListener("lostpointercapture", e => { touches.delete(e.pointerId); invalidate(); }, {signal});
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
    card.addEventListener("focusin", invalidate, {signal});
    card.addEventListener("focusout", invalidate, {signal});
    const stage = root.parentElement!;
    // The whole card, with the caption that lies over the stage.
    card.addEventListener("pointerenter", e => { hovered = e.pointerType === "mouse"; }, {signal});
    card.addEventListener("pointerleave", () => { hovered = false; }, {signal});
    const sight = new IntersectionObserver(entries => {
      visible = entries[entries.length - 1].isIntersecting;
      if (visible) invalidate();
    });
    sight.observe(stage);
    const size = new ResizeObserver(() => {
      const n = Math.min(1600, Math.round(canvas.clientWidth * devicePixelRatio));
      if (canvas.width !== n) { canvas.width = canvas.height = n; invalidate(); }
    });
    size.observe(canvas);
    function fallback() {
      draw = undefined;
      root.removeAttribute("data-ready");
      if (document.activeElement === canvas || document.activeElement === resetButton.current || document.activeElement === turnButton.current) {
        toggle.current?.querySelector<HTMLButtonElement>('[aria-pressed="true"]')?.focus();
      }
      setMode("static");
      target = [...rest];
      pose.splice(0, 3, ...rest);
      invalidate();
    }
    function syncMotionPreference() {
      observedReduced = reduced.matches;
      setReducedMotion(observedReduced);
    }
    syncMotionPreference();
    reduced.addEventListener("change", () => { syncMotionPreference(); invalidate(); }, { signal });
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
      sight.disconnect();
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
            {mode === "interactive" ? "Drag or use arrow keys to rotate" : mode === "static" ? "Static preview" : "Loading preview…"}
          </span>
          {mode === "interactive" && <>
            <button ref={turnButton} type="button" className="assembly-reset"
              aria-label={reducedMotion ? "Motion off: reduced motion preference" : paused ? "Resume automatic rotation" : "Pause automatic rotation"}
              aria-disabled={reducedMotion || undefined}
              onClick={() => { if (!matchMedia("(prefers-reduced-motion: reduce)").matches) setPaused(value => !value); }}>
              <svg aria-hidden="true" width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
                {paused || reducedMotion ? <path d="M5 3.5 12 8l-7 4.5Z" /> : <path d="M5.5 3.5v9m5-9v9" />}
              </svg>
              {reducedMotion ? "Motion off" : paused ? "Resume" : "Pause"}
            </button>
            <button ref={resetButton} type="button" className="assembly-reset assembly-reset-view" aria-label="Reset view" title="Reset view" onClick={() => resetView.current()}>
              <svg aria-hidden="true" width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
                <path d="M3 6a5.2 5.2 0 1 1 .5 5M3 2.8V6h3.3" />
              </svg>
              <span>Reset view</span>
            </button>
          </>}
        </div>
        <div className="drawing" data-after={after} ref={drawing}>
          <img src={asset("/media/jubilee-base.webp")} alt="Before: Jubilee extruder with the fan in its original position" aria-hidden={mode === "interactive" || after} width="1440" height="1440" fetchPriority="low" />
          <img src={asset("/media/jubilee-head.webp")} alt="After: Jubilee extruder with the fan relocated and turned" aria-hidden={mode === "interactive" || !after} width="1440" height="1440" fetchPriority="high" />
          <canvas
            tabIndex={mode === "interactive" ? 0 : -1}
            aria-hidden={mode !== "interactive" ? true : undefined}
            aria-describedby="jubilee-preview-description"
            title="Drag to rotate · Click and scroll to zoom · Double-click to reset"
            aria-label="Jubilee extruder. Drag or use arrow keys to rotate. Click and scroll, pinch or use plus and minus to zoom. Double-click or press Escape to reset. Pause automatic rotation using the button above. Automatic rotation holds still while keyboard focus is anywhere in this card."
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
          <a href={"https://github.com/" + sample.repo}>Jubilee by Machine Agency</a> · <a href={sample.license_url}>CC BY 4.0</a> · Adapted
        </small>
      </figcaption>
    </figure>
  );
}
