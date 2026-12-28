"use client";

import { useEffect, useRef, useState } from "react";
import { asset } from "@/lib/paths";
import { sampleByName } from "@/lib/samples";
import { DEFAULT_SAMPLE } from "@/lib/site";

const sample = sampleByName(DEFAULT_SAMPLE);
const clamp = (x: number, low: number, high: number) => Math.min(high, Math.max(low, x));
const center = [0, 0, 1];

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
    const marker = root.querySelector("circle")!;
    const line = root.querySelector("path")!;
    const abort = new AbortController();
    const { signal } = abort;
    const reduced = matchMedia("(prefers-reduced-motion: reduce)");
    const pose = [...center];
    let target = [...center];
    let frame = 0, previous = 0;
    let draw: Awaited<ReturnType<typeof import("@/lib/assembly").prepareAssembly>>;
    function update(now: number) {
      frame = 0;
      const speed = reduced.matches ? 1 : 1 - Math.exp(-Math.min(90, now - previous) / 54);
      previous = now;
      for (let i = 0; i < 3; i++) {
        const d = target[i] - pose[i];
        pose[i] = Math.abs(d) < .001 ? target[i] : pose[i] + d * speed;
      }
      const [yaw, pitch, zoom] = pose;
      const side = root.dataset.after === "true" ? 1 : 0;
      const c = Math.cos(yaw), s = Math.sin(yaw), a = Math.cos(pitch), b = Math.sin(pitch);
      const matrix = [c,b*s,-a*s, 0,a,b, s,-b*c,a*c];
      draw?.(side, matrix, zoom);
      root.toggleAttribute("data-active", !!draw && (yaw !== 0 || pitch !== 0 || zoom !== 1));
      const [x,y,z] = side ? [.36,.10,.62] : [.24,-.26,.57];
      const u = 50 + 50 * zoom * (x*c + z*s);
      const v = 50 - 50 * zoom * (x*b*s + y*a - z*b*c);
      marker.setAttribute("cx", String(u));
      marker.setAttribute("cy", String(v));
      line.setAttribute("d", `M${u} ${v} V${Math.min(v-2, 20 + Math.abs(78-u))} L78 20H98`);
      if (pose.some((n,i) => n !== target[i])) invalidate();
    }
    function invalidate() {
      if (draw && !frame) frame = requestAnimationFrame(update);
    }
    refresh.current = invalidate;
    function move(x = 0, y = 0, z = 0) {
      target = [clamp(target[0]+x, -.27, .27), clamp(target[1]+y, -.17, .17), clamp(target[2]+z, .9, 1.12)];
      invalidate();
    }
    function reset() { target = [...center]; invalidate(); }
    resetView.current = reset;
    const touches = new Map<number, [number, number]>();
    function distance() {
      const [a,b] = [...touches.values()];
      return Math.hypot(a[0]-b[0], a[1]-b[1]);
    }
    canvas.addEventListener("pointerdown", e => {
      if (e.button || !draw) return;
      canvas.setPointerCapture(e.pointerId);
      touches.set(e.pointerId, [e.clientX, e.clientY]);
    }, {signal});
    canvas.addEventListener("lostpointercapture", e => touches.delete(e.pointerId), {signal});
    canvas.addEventListener("pointermove", e => {
      const last = touches.get(e.pointerId);
      if (!last) return;
      const span = touches.size === 2 ? distance() : 0;
      touches.set(e.pointerId, [e.clientX, e.clientY]);
      if (span) move(0, 0, (distance()-span) / 380);
      else move((e.clientX-last[0]) * .004, (e.clientY-last[1]) * .004);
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
        case "ArrowLeft": move(-.08); break;
        case "ArrowRight": move(.08); break;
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
      const n = Math.min(1050, Math.round(canvas.clientWidth * devicePixelRatio));
      if (canvas.width !== n) { canvas.width = canvas.height = n; invalidate(); }
    });
    size.observe(canvas);
    function fallback() {
      draw = undefined;
      root.removeAttribute("data-ready");
      root.removeAttribute("data-active");
      if (document.activeElement === canvas || document.activeElement === resetButton.current) {
        toggle.current?.querySelector<HTMLButtonElement>('[aria-pressed="true"]')?.focus();
      }
      setMode("static");
      target = [...center];
      pose.splice(0, 3, ...center);
      update(performance.now());
    }
    canvas.addEventListener("webglcontextlost", fallback, {signal});
    const timer = window.setTimeout(async () => {
      try {
        const { prepareAssembly } = await import("@/lib/assembly");
        if (signal.aborted) return;
        draw = await prepareAssembly(canvas, Array.from(root.querySelectorAll("img")), signal);
        if (signal.aborted) return;
        if (!draw) { fallback(); return; }
        setMode("interactive");
        root.setAttribute("data-ready", "");
        invalidate();
      } catch {
        // The two original renders remain usable offline or without WebGL.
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
    <figure className="assembly">
      <div className="assembly-stage">
        <div className="drawing" data-after={after} ref={drawing}>
          <img src={asset("/media/jubilee-base.webp")} alt="" width="1440" height="1440" fetchPriority="low" />
          <img src={asset("/media/jubilee-head.webp")} alt="" width="1440" height="1440" fetchPriority="high" />
          <canvas
            tabIndex={mode === "interactive" ? 0 : -1}
            aria-hidden={mode !== "interactive" ? true : undefined}
            title="Drag to rotate · Click and scroll to zoom · Double-click to reset"
            aria-label="Jubilee extruder. Drag or use arrow keys to rotate. Click and scroll, pinch or use plus and minus to zoom. Double-click or press Escape to reset."
          />
          <svg className="leader" viewBox="0 0 100 100" aria-hidden="true">
            <path d={after ? "M68 45V30L78 20H98" : "M62 63V36L78 20H98"} />
            <circle cx={after ? 68 : 62} cy={after ? 45 : 63} r="1.4" />
          </svg>
          <div className="callout" aria-live="polite">
            Hotend fan
            <span>{after ? "Moved 19.6 mm · 180°" : "Original position"}</span>
          </div>
        </div>
        <div ref={toggle} className="revision-toggle" role="group" aria-label="Jubilee extruder revision">
          <button type="button" aria-pressed={!after} onClick={() => setAfter(false)}>Before</button>
          <button type="button" aria-pressed={after} onClick={() => setAfter(true)}>After</button>
        </div>
      </div>
      <div className="assembly-controls">
        <span role="status" className="assembly-hint">
          {mode === "interactive" ? "Drag or use arrow keys to rotate" : mode === "static" ? "Static preview · Switch revisions above" : "Loading interactive preview…"}
        </span>
        {mode === "interactive" && (
          <button ref={resetButton} type="button" className="assembly-reset" onClick={() => resetView.current()}>
            <svg aria-hidden="true" width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
              <path d="M3 6a5.2 5.2 0 1 1 .5 5M3 2.8V6h3.3" />
            </svg>
            Reset view
          </button>
        )}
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
