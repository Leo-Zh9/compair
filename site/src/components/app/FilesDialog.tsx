"use client";

import { useEffect, useId, useRef, useState } from "react";
import { extensions, ext, units, type Settings, type Unit } from "@/formats/settings";
import { asset } from "@/lib/paths";
import { mb } from "@/lib/format";
import type { Side } from "@/types";

export type Files = Partial<Record<Side, File>>;

const accept = extensions.map((x) => "." + x).join(",");

function DropSlot({
  side,
  file,
  onFile,
}: {
  side: Side;
  file?: File;
  onFile: (side: Side, f: File | undefined) => void;
}) {
  const id = useId();
  const [over, setOver] = useState(false);
  const label = side === "base" ? "old revision" : "new revision";
  return (
    <label
      htmlFor={id}
      onDragOver={(e) => {
        e.preventDefault();
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        e.stopPropagation();
        setOver(false);
        onFile(side, e.dataTransfer.files[0]);
      }}
      className={`flex min-w-0 min-h-32 cursor-pointer flex-col items-center justify-center gap-1 rounded-lg border-2 border-dashed px-4 py-6 text-center transition-colors focus-within:border-fg focus-within:bg-hover hover:border-fg hover:bg-hover ${
        over ? "border-fg bg-hover" : file ? "border-line-strong" : "border-line-strong"
      }`}
    >
      <input
        id={id}
        type="file"
        accept={accept}
        className="sr-only"
        onChange={(e) => onFile(side, e.target.files?.[0])}
      />
      {file ? (
        <>
          <span className="text-xs text-faint">{side === "base" ? "Old revision" : "New revision"}</span>
          <span className="max-w-full truncate font-mono text-sm text-fg">{file.name}</span>
          <span className="font-mono text-xs text-muted">{mb(file.size)}</span>
          <span className="mt-1 text-xs text-muted underline underline-offset-2">Replace</span>
        </>
      ) : (
        <>
          <span className="text-sm font-medium text-fg">
            <span aria-hidden="true" className="font-mono">
              +
            </span>{" "}
            Add {label}
          </span>
          <span className="text-xs text-muted">Choose a file or drop it here</span>
        </>
      )}
    </label>
  );
}

export function FilesDialog({
  open,
  onClose,
  files,
  setFile,
  onCompare,
  settings,
  setSettings,
  busy,
  status,
  onShowLimits,
}: {
  open: boolean;
  onClose: () => void;
  files: Files;
  setFile: (side: Side, f: File | undefined) => void;
  onCompare: () => void;
  settings: Settings;
  setSettings: (s: Settings) => void;
  busy: boolean;
  status: string;
  onShowLimits: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const hintId = useId();
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
  }, [open]);

  const [exampleError, setExampleError] = useState("");
  async function example() {
    try {
      const [a, b] = await Promise.all(
        ["arm-v1.urdf", "arm-v2.urdf"].map(async (name) => {
          const r = await fetch(asset("/examples/" + name));
          if (!r.ok) throw new Error();
          return new File([await r.blob()], name);
        }),
      );
      setFile("base", a);
      setFile("head", b);
      setExampleError("");
    } catch {
      setExampleError("Could not load the example. Try again.");
    }
  }
  const model = ![files.base, files.head].some((f) => f && /\.(urdf|xacro|dxf)$/i.test(f.name));
  const bad = [files.base, files.head].find((f) => f && !extensions.includes(ext(f.name)));
  const ready = !!files.base && !!files.head && !bad && !busy;

  const hint = bad
    ? `${bad.name} is unsupported. Export STEP or a mesh first.`
    : !files.base && !files.head
      ? "Add both files to compare."
      : !files.base
        ? "Add the old revision to compare."
        : !files.head
          ? "Add the new revision to compare."
          : "";

  return (
    <dialog
      ref={ref}
      onCancel={onClose}
      onClick={(e) => {
        if (e.target === ref.current) onClose(); // a click on the backdrop
      }}
      aria-labelledby="files-title"
      className="m-auto w-[min(40rem,calc(100vw-2rem))] rounded-lg border border-line-strong bg-bg p-0 text-fg"
    >
      <div className="space-y-5 p-5 sm:p-6">
        <div className="flex items-start justify-between gap-4">
          <div className="space-y-1">
            <h2 id="files-title" className="text-lg font-semibold">
              Compare your own files
            </h2>
            <p className="text-sm text-muted">Compare two models, robot descriptions or drawings.</p>
          </div>
          <button type="button" className="btn btn-ghost -mr-2 -mt-1" onClick={onClose} aria-label="Close">
            <span aria-hidden="true" className="text-lg leading-none">
              ×
            </span>
          </button>
        </div>

        <div className="grid grid-cols-2 gap-3">
          <DropSlot side="base" file={files.base} onFile={setFile} />
          <DropSlot side="head" file={files.head} onFile={setFile} />
        </div>

        <div className="space-y-2 text-sm text-muted">
          {!files.base && !files.head && (
            <>
              <p>STEP, IGES, BREP, STL, OBJ, 3MF, GLB, glTF, DAE, URDF, expanded Xacro and basic DXF.</p>
              <button className="link" type="button" onClick={example}>
                Try a robot arm comparison ↗
              </button>
              {exampleError && <p role="alert">{exampleError}</p>}
            </>
          )}
          {(["base", "head"] as const).map(
            (side) =>
              files[side] &&
              /\.(stl|obj|brep|dxf)$/i.test(files[side]!.name) && (
                <label key={side} className="flex items-center justify-between gap-2">
                  {side === "base" ? "Old" : "New"} units {ext(files[side]!.name) === "dxf" && "(if unspecified)"}
                  <select
                    className="rounded border border-line-strong bg-bg p-1 text-fg"
                    value={settings[side]}
                    onChange={(e) => setSettings({ ...settings, [side]: e.target.value as Unit })}
                  >
                    {Object.keys(units).map((u) => (
                      <option key={u}>{u}</option>
                    ))}
                  </select>
                </label>
              ),
          )}
          {model && (files.base || files.head) && (
            <label className="flex items-center justify-between gap-2">
              Surface threshold (mm)
              <input
                className="w-24 rounded border border-line-strong bg-bg p-1 text-right text-fg"
                type="number"
                min="0.001"
                max="100"
                step="any"
                value={Number.isFinite(settings.tolerance) ? settings.tolerance : ""}
                onChange={(e) => setSettings({ ...settings, tolerance: e.target.valueAsNumber })}
              />
            </label>
          )}
          {files.base && files.head && (
            <button
              className="link"
              type="button"
              onClick={() => {
                setFile("base", files.head);
                setFile("head", files.base);
                setSettings({ ...settings, base: settings.head, head: settings.base });
              }}
            >
              Swap revisions
            </button>
          )}
        </div>
        <div className="space-y-2">
          <button
            type="button"
            className="btn btn-primary btn-lg w-full"
            disabled={!ready}
            aria-describedby={hint ? hintId : undefined}
            onClick={onCompare}
          >
            {busy ? "Comparing…" : "Compare in this browser"}
          </button>
          <p id={hintId} className="min-h-5 text-center text-sm text-muted" role="status" aria-live="polite">
            {status || hint}
          </p>
        </div>

        <ul className="space-y-1.5 border-t border-line pt-4 text-sm text-muted">
          <li>Files stay in this browser.</li>
          <li>
            Small edits can go undetected.{" "}
            <button type="button" className="link" onClick={onShowLimits}>
              Comparison limits
            </button>
          </li>
        </ul>
      </div>
    </dialog>
  );
}
