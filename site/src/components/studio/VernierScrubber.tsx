"use client";

import { BEFORE } from "./pairNames";
import { useCallback, useRef, useState } from "react";
import type { DragMode, OverlayFocus, SingleMode, StudioLayout } from "./StudioViewport";

import { studioActions, studioHint } from "./studioActions";
import { LoadingBar } from "./LoadingBar";
import { leaves } from "./leaves";

const SINGLE_MODES = ["standard", "wipe", "overlay"] as const;

const TICK_COUNT = 21;
const DETENTS = [0, 50, 100];

function clamp(v: number, min = 0, max = 100) {
  return Math.max(min, Math.min(max, v));
}

function roundWipe(v: number): number {
  return Math.round(clamp(v) * 10) / 10;
}

function formatWipe(v: number): string {
  const r = roundWipe(v);
  return Number.isInteger(r) ? String(r) : r.toFixed(1);
}

function snapDetent(v: number, radius = 3): number {
  for (const d of DETENTS) {
    if (Math.abs(v - d) <= radius) return d;
  }
  return v;
}

function IconFit() {
  return (
    <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M2.5 5.5v-2a1 1 0 0 1 1-1h2M10.5 2.5h2a1 1 0 0 1 1 1v2M13.5 10.5v2a1 1 0 0 1-1 1h-2M5.5 13.5h-2a1 1 0 0 1-1-1v-2" />
    </svg>
  );
}

// An axis with an arrow around it: from left to right, or into the screen.
const TURNS = {
  turnToward: "M1 11.2H4.2M8 11.2H19M13.6 8A4 7.6 0 1 0 6.7 15.6M7.8 12.3L6.7 15.6L4.1 13.4",
  turnRight: "M2 18L10 10M16 4L18 2M3.6 12.8A5.4 7.4 45 1 1 7.9 16.5M10.9 18.1L7.9 16.5L10.5 14.3",
};
function IconTurn({ d }: { d: string }) {
  return (
    <svg width="18" height="18" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={d} />
    </svg>
  );
}

function IconEye() {
  return (
    <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M1.6 8c1.1-2.4 3.5-4.2 6.4-4.2s5.3 1.8 6.4 4.2c-1.1 2.4-3.5 4.2-6.4 4.2S2.7 10.4 1.6 8Z" />
      <circle cx="8" cy="8" r="1.9" />
    </svg>
  );
}

function IconPan() {
  return (
    <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.45" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M8 1.8v12.4M1.8 8h12.4M6 3.8 8 1.8l2 2M6 12.2l2 2 2-2M3.8 6l-2 2 2 2M12.2 6l2 2-2 2" />
    </svg>
  );
}

// A bulb, struck through while the lights are off.
function IconLights({ on }: { on: boolean }) {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M6.2 11.6c0-.8-.3-1.3-.9-1.9a4.2 4.2 0 1 1 5.4 0c-.6.6-.9 1.1-.9 1.9ZM6.7 14.2h2.6" />
      {!on && <path d="M2 2l12 12" />}
    </svg>
  );
}

function IconFade() {
  return (
    <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <circle cx="6.2" cy="8" r="3.8" strokeOpacity="0.45" />
      <circle cx="9.8" cy="8" r="3.8" />
    </svg>
  );
}

function IconLink() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M6.8 9.2a2.6 2.6 0 0 0 3.7 0l2-2a2.6 2.6 0 0 0-3.7-3.7L7.7 4.6M9.2 6.8a2.6 2.6 0 0 0-3.7 0l-2 2a2.6 2.6 0 0 0 3.7 3.7l1.1-1.1" />
    </svg>
  );
}

function IconUnlink() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M10.5 5.5 11.7 4.3a2.4 2.4 0 0 1 3.4 3.4l-1.2 1.2M5.5 10.5l-1.2 1.2a2.4 2.4 0 0 1-3.4-3.4l1.2-1.2M2.5 2.5l11 11" />
    </svg>
  );
}

export interface VernierScrubberProps {
  layout: StudioLayout;
  singleMode: SingleMode;
  onSingleMode: (mode: SingleMode) => void;
  overlayFocus: OverlayFocus;
  onOverlayFocus: (focus: OverlayFocus) => void;
  fadeUnchanged: boolean;
  onToggleFade: () => void;
  synced: boolean;
  onToggleSync: () => void;
  dragMode?: DragMode;
  onToggleDragMode?: () => void;
  lit: boolean;
  onToggleLights?: () => void;
  wipe: number;
  targetWipe?: number;
  onWipe: (wipe: number) => void;
  onScrubChange: (scrubbing: boolean) => void;
  /** For drawings, which have only one side. */
  onFitAll?: () => void;
  onTurn: (way: "toward" | "right") => void;
  baseLabel?: string;
  activeLabel: string;
  hiddenCount: number;
  onShowAllHidden: () => void;
  /** Names the hidden groups of changes. */
  hiddenGroups: string;
  onShowAllGroups: () => void;
  /** Nothing is open yet, so the loading bar takes the middle of the stage. */
  empty?: boolean;
  progressMessage?: string | null;
  progressPart?: number;
  onCancelProgress?: () => void;
}

export function VernierScrubber({
  layout,
  singleMode,
  onSingleMode,
  overlayFocus,
  onOverlayFocus,
  fadeUnchanged,
  onToggleFade,
  synced,
  onToggleSync,
  dragMode = "orbit",
  onToggleDragMode,
  lit,
  onToggleLights,
  wipe,
  targetWipe,
  onWipe,
  onScrubChange,
  onFitAll,
  onTurn,
  baseLabel = BEFORE,
  activeLabel,
  hiddenCount,
  onShowAllHidden,
  hiddenGroups,
  onShowAllGroups,
  empty,
  progressMessage,
  progressPart,
  onCancelProgress,
}: VernierScrubberProps) {
  const rulerRef = useRef<HTMLDivElement | null>(null);
  const pctInputRef = useRef<HTMLInputElement | null>(null);
  const cancelEditRef = useRef(false);
  const [dragging, setDragging] = useState(false);
  const [editingPct, setEditingPct] = useState(false);
  const [pctDraft, setPctDraft] = useState("");

  const effectiveTarget = targetWipe ?? wipe;
  const modeIndex = Math.max(0, SINGLE_MODES.indexOf(singleMode));

  const valueFromClientX = useCallback((clientX: number, snapRadius = 0) => {
    const el = rulerRef.current;
    if (!el) return 0;
    const rect = el.getBoundingClientRect();
    const raw = clamp(((clientX - rect.left) / Math.max(rect.width, 1)) * 100);
    return roundWipe(snapRadius > 0 ? snapDetent(raw, snapRadius) : raw);
  }, []);

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    setDragging(true);
    onScrubChange(true);
    onWipe(valueFromClientX(e.clientX, 2.2));
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragging) return;
    onWipe(valueFromClientX(e.clientX, 2.2));
  };

  const finishDrag = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragging) return;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    onWipe(valueFromClientX(e.clientX, 3.5));
    setDragging(false);
    onScrubChange(false);
  };

  const handleSliderKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const step = e.shiftKey ? 5 : 1;
    if (e.key === "ArrowLeft") {
      e.preventDefault();
      onWipe(roundWipe(effectiveTarget - step));
    } else if (e.key === "ArrowRight") {
      e.preventDefault();
      onWipe(roundWipe(effectiveTarget + step));
    } else if (e.key === "Home") {
      e.preventDefault();
      onWipe(0);
    } else if (e.key === "End") {
      e.preventDefault();
      onWipe(100);
    }
  };

  const commitPctEdit = useCallback(() => {
    if (cancelEditRef.current) {
      cancelEditRef.current = false;
      setEditingPct(false);
      return;
    }
    const parsed = parseFloat(pctDraft);
    if (Number.isFinite(parsed)) {
      onWipe(roundWipe(parsed));
    }
    setEditingPct(false);
  }, [pctDraft, onWipe]);

  const showWipeTray = !progressMessage && layout === "single" && singleMode === "wipe";
  const showOverlayTray = !progressMessage && layout === "single" && singleMode === "overlay";
  const showHiddenBtn = !progressMessage && hiddenCount > 0;
  const showGroupsBtn = !progressMessage && !!hiddenGroups;
  const hasTray = !!progressMessage || showWipeTray || showOverlayTray || showHiddenBtn || showGroupsBtn;

  const partButtons = (
    <>
      <button
        type="button"
        className="studio-bar-btn"
        aria-pressed={fadeUnchanged}
        onClick={onToggleFade}
        {...studioHint(studioActions.fade)}
        aria-label={studioActions.fade.label}
      >
        <IconFade />
        <span className="studio-bar-fade-label-full">{studioActions.fade.label}</span>
      </button>

      {onToggleDragMode && (
        <button
          type="button"
          className="studio-bar-btn is-icon-only studio-pan-btn"
          aria-pressed={dragMode === "pan"}
          onClick={onToggleDragMode}
          {...studioHint(studioActions.pan)}
          aria-label={studioActions.pan.label}
        >
          <IconPan />
        </button>
      )}

      {onToggleLights && (
        <button type="button" className="studio-bar-btn is-icon-only studio-lights-btn" onClick={onToggleLights} aria-keyshortcuts={studioActions.lights.key}
          {...studioHint({ ...studioActions.lights, label: lit ? "Turn off lights" : "Turn on lights" })} aria-label={lit ? "Turn off lights" : "Turn on lights"}>
          <IconLights on={lit} />
        </button>
      )}
    </>
  );

  const turnButtons = onFitAll ? (
    <button type="button" className="studio-bar-btn" onClick={onFitAll} {...studioHint(studioActions.reset)} aria-label={studioActions.reset.label}>
      <IconFit />
      <span>{studioActions.reset.label}</span>
    </button>
  ) : (
    <div className="studio-turn-group" role="group" aria-label="Rotate the model">
      {(["turnToward", "turnRight"] as const).map((name) => (
        <button key={name} type="button" className="studio-bar-btn is-icon-only" onClick={() => onTurn(name === "turnToward" ? "toward" : "right")}
          {...studioHint(studioActions[name])} aria-label={studioActions[name].label} aria-keyshortcuts={studioActions[name].key}>
          <IconTurn d={TURNS[name]} />
        </button>
      ))}
    </div>
  );

  return (
    <>
      {/* Secondary Contextual Tray — sits cleanly 8px above the locked primary bottom bar */}
      {hasTray && (
        <div ref={leaves} className="studio-tray-anchor" data-alone={(empty && !!progressMessage) || undefined}>
          {progressMessage ? (
            <LoadingBar step={progressMessage} part={progressPart} onCancel={onCancelProgress} />
          ) : (
            <>
              {showWipeTray && (
                <div ref={leaves} className="studio-tray studio-surface-bar" role="toolbar" aria-label="Before and after wipe">
                  <span className="studio-tray-label studio-tray-name">{baseLabel}</span>
                  <div
                    ref={rulerRef}
                    role="slider"
                    tabIndex={0}
                    aria-label="Before and after wipe position"
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-valuenow={roundWipe(wipe)}
                    aria-valuetext={`${formatWipe(wipe)}%`}
                    className="studio-ruler"
                    onPointerDown={handlePointerDown}
                    onPointerMove={handlePointerMove}
                    onPointerUp={finishDrag}
                    onPointerCancel={finishDrag}
                    onKeyDown={handleSliderKeyDown}
                  >
                    <div className="studio-ruler-rail">
                      <div className="studio-ruler-line" />
                      <div className="studio-ruler-ticks" aria-hidden="true">
                        {Array.from({ length: TICK_COUNT }, (_, i) => {
                          const detent = i === 0 || i === 10 || i === 20;
                          const major = i === 5 || i === 15;
                          return (
                            <span
                              key={i}
                              className="studio-tick"
                              data-detent={detent || undefined}
                              data-major={major || undefined}
                            />
                          );
                        })}
                      </div>
                      <div
                        className="studio-thumb"
                        data-dragging={dragging || undefined}
                        style={{
                          left: `${wipe}%`,
                          transition: dragging
                            ? "none"
                            : "transform 160ms var(--studio-spring)",
                        }}
                        aria-hidden="true"
                      />
                    </div>
                  </div>
                  <span className="studio-tray-label studio-tray-name">{activeLabel}</span>
                  <span className="studio-tray-sep" aria-hidden="true" />
                  <span className="studio-vernier-input-wrap">
                    <input
                      ref={pctInputRef}
                      type="text"
                      inputMode="decimal"
                      className="studio-vernier-input"
                      aria-label="Wipe percentage"
                      value={editingPct ? pctDraft : formatWipe(wipe)}
                      onFocus={(e) => {
                        cancelEditRef.current = false;
                        setEditingPct(true);
                        setPctDraft(formatWipe(effectiveTarget));
                        const input = e.currentTarget;
                        input.select();
                        requestAnimationFrame(() => { // selecting takes the focus back
                          if (document.activeElement === input) input.select();
                        });
                      }}
                      onChange={(e) => {
                        const raw = e.target.value;
                        if (/^\d*(\.\d?)?$/.test(raw)) {
                          setPctDraft(raw);
                        }
                      }}
                      onBlur={commitPctEdit}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") {
                          e.preventDefault();
                          commitPctEdit();
                          e.currentTarget.blur();
                        } else if (e.key === "Escape") {
                          e.preventDefault();
                          e.stopPropagation();
                          cancelEditRef.current = true;
                          setEditingPct(false);
                          e.currentTarget.blur();
                        }
                      }}
                    />
                    <span className="studio-vernier-unit" aria-hidden="true">%</span>
                  </span>
                </div>
              )}

              {showOverlayTray && (
                <div ref={leaves} className="studio-tray studio-surface-bar" role="toolbar" aria-label="Overlay foreground revision">
                  <span className="studio-tray-label">Foreground</span>
                  <div className="studio-overlay-seg" role="group" aria-label="Foreground revision">
                    <button
                      type="button"
                      className="studio-overlay-btn"
                      aria-pressed={overlayFocus === "new"}
                      onClick={() => onOverlayFocus("new")}
                      data-tip={`Bring ${activeLabel} to front`}
                      data-key="Space"
                    >
                      {activeLabel}
                    </button>
                    <button
                      type="button"
                      className="studio-overlay-btn"
                      aria-pressed={overlayFocus === "old"}
                      onClick={() => onOverlayFocus("old")}
                      data-tip={`Bring ${baseLabel} to front`}
                      data-key="Space"
                    >
                      {baseLabel}
                    </button>
                  </div>
                </div>
              )}

              {showGroupsBtn && (
                <div ref={leaves} className="studio-tray studio-surface-bar">
                  <button type="button" className="studio-tray-btn" onClick={onShowAllGroups} data-tip="Show all changes">
                    <IconEye />
                    <span className="studio-tabular">{hiddenGroups} hidden · Show</span>
                  </button>
                </div>
              )}

              {showHiddenBtn && (
                <div ref={leaves} className="studio-tray studio-surface-bar">
                  <button
                    type="button"
                    className="studio-tray-btn"
                    onClick={onShowAllHidden}
                    data-tip="Restore all hidden parts"
                  >
                    <IconEye />
                    <span className="studio-tabular">Show {hiddenCount} hidden</span>
                  </button>
                </div>
              )}
            </>
          )}
        </div>
      )}

      {/* Primary Locked Bottom Bar — zero horizontal or vertical shift across Standard / Wipe / Overlay */}
      <nav
        className="studio-bottom-bar studio-surface-bar"
        aria-label={layout === "single" ? "Display mode" : "Side-by-side display controls"}
      >
        {layout === "single" ? (
          <>
            <div className="studio-mode-group" role="group" aria-label="Comparison mode">
              <span
                className="studio-mode-indicator"
                style={{ transform: `translateX(${modeIndex * 100}%)` }}
                aria-hidden="true"
              />
              {SINGLE_MODES.map((m) => (
                <button
                  key={m}
                  type="button"
                  className="studio-mode-btn"
                  aria-pressed={singleMode === m}
                  onClick={() => onSingleMode(m)}
                  {...studioHint(studioActions[m])}
                  aria-keyshortcuts={studioActions[m].key}
                >
                  {studioActions[m].label}
                </button>
              ))}
            </div>

            <span className="studio-tray-sep" aria-hidden="true" />

            {partButtons}

            <span className="studio-tray-sep" aria-hidden="true" />

            {turnButtons}
          </>
        ) : (
          <>
            <button
              type="button"
              className="studio-bar-btn studio-sync-btn"
              aria-pressed={synced}
              aria-keyshortcuts={studioActions.sync.key}
              {...studioHint(studioActions.sync)}
              aria-label={studioActions.sync.label}
              onClick={onToggleSync}
            >
              {synced ? <IconLink /> : <IconUnlink />}
              <span>{studioActions.sync.label}</span>
            </button>

            {partButtons}

            <span className="studio-tray-sep" aria-hidden="true" />

            {turnButtons}
          </>
        )}
      </nav>
    </>
  );
}
