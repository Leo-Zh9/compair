"use client";

import { useEffect, useId, useRef, useState } from "react";
import { mb } from "@/lib/format";
import type { Side } from "@/types";

export type Files = Partial<Record<Side, File>>;

const isStep = (f: File) => /\.(step|stp)$/i.test(f.name);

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
      className={`flex min-h-32 cursor-pointer flex-col items-center justify-center gap-1 rounded-lg border-2 border-dashed px-4 py-6 text-center transition-colors focus-within:border-fg focus-within:bg-hover hover:border-fg hover:bg-hover ${
        over ? "border-fg bg-hover" : file ? "border-line-strong" : "border-line-strong"
      }`}
    >
      <input
        id={id}
        type="file"
        accept=".step,.stp,.STEP,.STP"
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
          <span className="text-base font-medium text-fg">
            <span aria-hidden="true" className="font-mono">+</span> Add {label}
          </span>
          <span className="text-xs text-muted">Click to choose a .step or .stp file, or drop it here</span>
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
  busy,
  status,
  onShowLimits,
}: {
  open: boolean;
  onClose: () => void;
  files: Files;
  setFile: (side: Side, f: File | undefined) => void;
  onCompare: () => void;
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

  const bad = [files.base, files.head].find((f) => f && !isStep(f));
  const ready = !!files.base && !!files.head && !bad && !busy;
  const hint = bad
    ? `${bad.name} is not a .step or .stp file. Only STEP is supported.`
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
      onClose={onClose}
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
            <p className="text-sm text-muted">Two STEP exports of the same assembly: the old revision and the new one.</p>
          </div>
          <button type="button" className="btn btn-ghost -mr-2 -mt-1" onClick={onClose} aria-label="Close">
            <span aria-hidden="true" className="text-lg leading-none">×</span>
          </button>
        </div>

        <div className="grid gap-3 sm:grid-cols-2">
          <DropSlot side="base" file={files.base} onFile={setFile} />
          <DropSlot side="head" file={files.head} onFile={setFile} />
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
          <li>Files stay in this browser. Nothing is uploaded.</li>
          <li>
            Approximate: meshes only, so small, mirrored or flipped changes can be missed.{" "}
            <button type="button" className="link" onClick={onShowLimits}>
              What it cannot see
            </button>
          </li>
          <li>First use downloads a 7.6 MB STEP reader (3.1 MB compressed), once.</li>
        </ul>
      </div>
    </dialog>
  );
}
