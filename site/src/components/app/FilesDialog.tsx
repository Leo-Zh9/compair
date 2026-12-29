"use client";

import { useEffect, useId, useRef, useState } from "react";
import { ext, extensions, units, type Settings, type Unit } from "@/formats/settings";
import type { PrecisionMode } from "@/approx/flatten";
import { pairError, type Files } from "@/lib/filePair";
import { asset } from "@/lib/paths";
import type { Side } from "@/types";
import { glideHeight } from "../glideHeight";
import { BrowserLimits } from "../Limits";

// Safari on iPhone and iPad ignores the endings that it has no type for, such as .step, and lets nobody choose
// these files. So a touch screen offers all files. The dialog says when it cannot read one.
const filter = () => (matchMedia("(pointer: fine)").matches ? extensions.map((x) => "." + x).join(",") : undefined);
type Add = (files: File[], side?: Side) => void;

function DropSlot({ side, file, add, accept }: { side: Side; file?: File; add: Add; accept?: string }) {
  const id = useId();
  const [over, setOver] = useState(false);
  const label = side === "base" ? "Old revision" : "New revision";
  return (
    <div className="file-slot">
      <label
        htmlFor={id}
        data-over={over}
        onDragOver={(e) => {
          e.preventDefault();
          setOver(true);
        }}
        onDragLeave={() => setOver(false)}
        onDrop={(e) => {
          e.preventDefault();
          e.stopPropagation();
          setOver(false);
          add([...e.dataTransfer.files], side);
        }}
      >
        <input
          id={id}
          type="file"
          multiple
          accept={accept}
          className="sr-only"
          aria-label={label}
          onChange={(e) => {
            const files = [...(e.target.files ?? [])];
            if (files.length) add(files, side);
            e.target.value = "";
          }}
        />
        <strong>{label}</strong>
        {file ? (
          <>
            <span className="file-name" title={file.name}>
              {file.name}
            </span>
            <small>
              {file.size < 1000000 ? Math.ceil(file.size / 1000) + " KB" : (file.size / 1000000).toFixed(1) + " MB"} ·
              Replace
            </small>
          </>
        ) : (
          <>
            <svg
              aria-hidden
              width="23"
              height="23"
              viewBox="0 0 24 24"
              stroke="currentColor"
              strokeWidth="1.5"
              fill="none"
            >
              <path d="M12 4v16M4 12h16" />
            </svg>
            <small>Choose or drop a file</small>
          </>
        )}
      </label>
      {file && (
        <button type="button" aria-label={"Remove " + label.toLowerCase()} onClick={() => add([], side)}>
          ×
        </button>
      )}
    </div>
  );
}

// The arm pair is authored for this site. Studio offers it among its samples too.
export class ExampleFile extends File {} // counted as a sample, not as the reader's own files
export const armExample = (signal?: AbortSignal) => Promise.all(
  ["arm-v1.urdf", "arm-v2.urdf"].map(async (name) => {
    const r = await fetch(asset("/examples/" + name), { signal });
    if (!r.ok) throw new Error();
    return new ExampleFile([await r.blob()], name);
  }),
);

export function FilesDialog({
  open,
  onClose,
  files,
  add,
  onCompare,
  onPull,
  onEdit,
  settings,
  setSettings,
  busy,
  status,
}: {
  open: boolean;
  onClose: () => void;
  files: Files;
  add: Add;
  onCompare: () => void;
  onPull: (link: string) => void;
  onEdit: () => void;
  settings: Settings;
  setSettings: (settings: Settings) => void;
  busy: boolean;
  status: string;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const pressedOutside = useRef(false);
  const hintId = useId();
  const [exampleError, setExampleError] = useState("");
  const [loading, setLoading] = useState(false);
  const [link, setLink] = useState("");
  const exampleToken = useRef(0);
  const exampleAbort = useRef<AbortController | null>(null);
  useEffect(() => () => {
    exampleAbort.current?.abort();
    exampleAbort.current = null;
  }, []);
  useEffect(() => glideHeight(ref.current!), []);
  useEffect(() => {
    const d = ref.current;
    if (open && d && !d.open) d.showModal();
    if (!open) {
      d?.close();
      exampleToken.current++;
      exampleAbort.current?.abort();
      exampleAbort.current = null;
      setLoading(false);
      setExampleError("");
    }
  }, [open]);
  async function example() {
    const token = ++exampleToken.current;
    exampleAbort.current?.abort();
    const abort = exampleAbort.current = new AbortController();
    setLoading(true);
    setExampleError("");
    try {
      const pair = await armExample(abort.signal);
      if (!abort.signal.aborted && exampleToken.current === token) pair.forEach((file, i) => add([file], i ? "head" : "base"));
    } catch {
      if (!abort.signal.aborted && exampleToken.current === token) setExampleError("Could not load the example. Try again.");
    } finally {
      abort.abort();
      if (exampleAbort.current === abort) {
        exampleAbort.current = null;
        setLoading(false);
      }
    }
  }
  const { base, head } = files;
  const model = ![base, head].some((f) => f && /\.(urdf|xacro|dxf)$/i.test(f.name));
  const cadPair = !!(base && head && [base, head].some((f) => /\.(ste?p|ige?s|brep)$/i.test(f.name)));
  const error = pairError(files, settings);
  const message = error || status || exampleError;
  const empty = !base && !head;
  const accept = open ? filter() : undefined;
  const pull = empty && !!link.trim();
  const ready = (pull || (base && head && !error)) && !busy && !loading;
  return (
    <dialog
      ref={ref}
      aria-labelledby="files-title"
      className="file-dialog"
      onCancel={onClose}
      onPointerDown={(e) => {
        pressedOutside.current = e.target === ref.current;
      }}
      onClick={(e) => {
        // People click around while they wait, so only × and Escape cancel. Selecting text in a field
        // can end outside, which is no click beside the window. Nor is the second click of a double click.
        if (e.target === ref.current && pressedOutside.current && e.detail < 2 && !busy && !loading) onClose();
      }}
    >
      <div className="dialog-inner">
        <button className="close" type="button" aria-label={busy ? "Cancel comparison" : "Close"} onClick={onClose}>
          ×
        </button>
        <h2 id="files-title">Compare your own files</h2>
        <p>Files stay on this device. Up to 100 MB each, or about 200 MB for binary STL. Choose the same pair and settings after reloading to recover saved decisions when local storage is available.</p>
        <fieldset disabled={busy || loading}>
          <div className="slots">
            <DropSlot side="base" file={base} add={add} accept={accept} />
            <DropSlot side="head" file={head} add={add} accept={accept} />
          </div>
          {!empty && (
            <div className="file-options">
              {base && head && (
                <button
                  type="button"
                  onClick={() => {
                    add([head], "base");
                    add([base], "head");
                    setSettings({ ...settings, base: settings.head, head: settings.base });
                  }}
                >
                  <span aria-hidden>⇄</span> Swap revisions
                </button>
              )}
              {(["base", "head"] as const).map(
                (side) =>
                  files[side] &&
                  /\.(stl|obj|brep|dxf)$/i.test(files[side]!.name) && (
                    <label key={side}>
                      {side === "base" ? "Old" : "New"} units {ext(files[side]!.name) === "dxf" && "(if unspecified)"}
                      <select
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
              {model && base && head && (
                <label>
                  Surface threshold (mm)
                  <input
                    type="number"
                    min="0.001"
                    max="100"
                    step="any"
                    value={Number.isFinite(settings.tolerance) ? settings.tolerance : ""}
                    onChange={(e) => setSettings({ ...settings, tolerance: e.target.valueAsNumber })}
                  />
                </label>
              )}
              {cadPair && (
                <label>
                  Precision
                  <select
                    value={settings.precision ?? "auto"}
                    onChange={(e) => setSettings({ ...settings, precision: e.target.value as PrecisionMode })}
                  >
                    <option value="auto">Auto (recommended)</option>
                    <option value="ultra">Ultra (0.01 mm)</option>
                    <option value="high">High (0.02 mm)</option>
                    <option value="standard">Standard (0.1 mm)</option>
                    <option value="coarse">Coarse (0.25 mm)</option>
                  </select>
                </label>
              )}
            </div>
          )}
        </fieldset>
        {empty && (
          <>
            <p className="file-formats">
              STEP, IGES, BREP, STL, OBJ, 3MF, GLB, glTF, DAE, URDF, expanded Xacro and basic DXF.
            </p>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (ready) onPull(link);
              }}
            >
              <label className="source">
                Or open a public pull request. Its files come from GitHub.
                <input
                  type="text"
                  inputMode="url"
                  placeholder="https://github.com/…"
                  value={link}
                  disabled={busy || loading}
                  onChange={(e) => {
                    setLink(e.target.value);
                    onEdit();
                  }}
                />
              </label>
            </form>
          </>
        )}
        <p className="file-status" role="status" id={hintId}>
          {message}
        </p>
        <button
          className="btn btn-primary btn-lg w-full"
          type="button"
          disabled={!ready}
          onClick={pull ? () => onPull(link) : onCompare}
          aria-describedby={hintId}
        >
          {pull
            ? busy
              ? "Opening…"
              : "Open pull request"
            : busy
              ? "Comparing…"
              : base && !head
                ? "Add the new revision"
                : !base && head
                  ? "Add the old revision"
                  : "Compare in this browser"}
        </button>
        <div className="file-help">
          {empty && (
            <button type="button" disabled={loading} onClick={example}>
              {loading ? "Loading example…" : "Try a robot arm comparison"}
            </button>
          )}
          <details>
            <summary>Comparison limits</summary>
            <BrowserLimits />
          </details>
        </div>
      </div>
    </dialog>
  );
}
