"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import {
  UPLOAD_FILENAME_HEADER,
  UPLOAD_LABEL_HEADER,
  type ApiError,
  type RequestComparisonRequest,
  type RequestComparisonResponse,
  type RevisionRow,
  type UploadRevisionResponse,
} from "@/lib/contracts";
import { useRevisionStream } from "@/lib/hooks";
import { postJson } from "./Forms";

export function UploadForm({ assemblyId, nextSeq }: { assemblyId: number; nextSeq: number }) {
  const router = useRouter();
  const [file, setFile] = useState<File | null>(null);
  const [label, setLabel] = useState("");
  const [progress, setProgress] = useState<number | null>(null);
  const [error, setError] = useState<ApiError | null>(null);
  const [done, setDone] = useState<UploadRevisionResponse | null>(null);
  const input = useRef<HTMLInputElement>(null);

  function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!file) return;
    setError(null);
    setDone(null);
    setProgress(0);
    // XHR rather than fetch: it reports upload progress for large files.
    const xhr = new XMLHttpRequest();
    xhr.open("POST", `/api/assemblies/${assemblyId}/revisions`);
    xhr.setRequestHeader("content-type", "application/octet-stream");
    xhr.setRequestHeader(UPLOAD_LABEL_HEADER, encodeURIComponent(label.trim() || `rev ${nextSeq}`));
    xhr.setRequestHeader(UPLOAD_FILENAME_HEADER, encodeURIComponent(file.name));
    xhr.upload.onprogress = (ev) => ev.lengthComputable && setProgress(ev.loaded / ev.total);
    xhr.onload = () => {
      setProgress(null);
      let body: unknown = null;
      try {
        body = JSON.parse(xhr.responseText);
      } catch {}
      if (xhr.status >= 200 && xhr.status < 300) {
        setDone(body as UploadRevisionResponse);
        setFile(null);
        setLabel("");
        if (input.current) input.current.value = "";
        router.refresh();
      } else {
        const err = body as ApiError | null;
        setError(err?.code ? err : { code: `http_${xhr.status}`, message: xhr.statusText || "upload failed" });
      }
    };
    xhr.onerror = () => {
      setProgress(null);
      setError({ code: "network", message: "upload failed: network error" });
    };
    xhr.send(file);
  }

  return (
    <form onSubmit={submit} className="stack">
      <div className="row" style={{ alignItems: "flex-end" }}>
        <label className="field">
          STEP file (.step, .stp)
          <input ref={input} type="file" accept=".step,.stp,.STEP,.STP" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
        </label>
        <label className="field">
          Label
          <input type="text" value={label} placeholder={`rev ${nextSeq}`} onChange={(e) => setLabel(e.target.value)} />
        </label>
        <button className="primary" disabled={!file || progress !== null}>
          Upload as revision {nextSeq}
        </button>
      </div>
      {progress !== null && <div className="small muted">Uploading… {Math.round(progress * 100)}%</div>}
      {error && (
        <div className="banner err small">
          <span className="mono">{error.code}</span>: {error.message}
        </div>
      )}
      {done && (
        <div className="small">
          Stored as revision {done.seq} (sha256 <span className="mono">{done.sha256.slice(0, 12)}</span>, {done.bytes.toLocaleString()} bytes). Import
          runs in the background; its status updates below.
        </div>
      )}
    </form>
  );
}

// Follows a revision that is still importing, or ready but still waiting for its
// comparison, and reloads the page data when either arrives.
export function LiveStatus({
  revisionId,
  status,
  awaitingComparison,
}: {
  revisionId: number;
  status: RevisionRow["status"];
  awaitingComparison: boolean;
}) {
  const router = useRouter();
  const live = status === "importing" || awaitingComparison;
  const { snapshot, connected } = useRevisionStream(live ? revisionId : null);
  const current = snapshot?.status ?? status;
  const compared = awaitingComparison && !!snapshot?.comparison_id;
  useEffect(() => {
    if (snapshot && (snapshot.status !== status || compared)) router.refresh();
  }, [snapshot, status, compared, router]);
  const active = snapshot?.jobs.filter((j) => j.state === "running" || j.state === "queued") ?? [];
  return (
    <span className="row" style={{ gap: 4 }}>
      <span className={`badge ${current}`}>{current}</span>
      {live && (
        <span className="small muted">
          {connected ? "live" : "connecting"}
          {active.length > 0 && `: ${active.map((j) => `${j.kind} ${j.state}`).join(", ")}`}
          {active.length === 0 && current === "ready" && awaitingComparison && ": waiting for comparison"}
        </span>
      )}
    </span>
  );
}

export function ComparePicker({
  slug,
  assemblyId,
  revisions,
}: {
  slug: string;
  assemblyId: number;
  revisions: RevisionRow[];
}) {
  const router = useRouter();
  const ready = revisions.filter((r) => r.status === "ready").sort((a, b) => a.seq - b.seq);
  const [base, setBase] = useState(ready.length >= 2 ? ready[ready.length - 2].seq : 0);
  const [head, setHead] = useState(ready.length >= 1 ? ready[ready.length - 1].seq : 0);
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function go(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setMsg(null);
    const r = await postJson<RequestComparisonRequest, RequestComparisonResponse>(`/api/assemblies/${assemblyId}/comparisons`, {
      baseSeq: base,
      headSeq: head,
    });
    setBusy(false);
    if (!r.ok) return setMsg(r.error.message);
    if (r.data.comparisonId) router.push(`/p/${slug}/a/${assemblyId}/compare/${r.data.comparisonId}`);
    else setMsg(`Comparison queued for revision ${base} → ${head}. It appears in the list when the analysis service finishes.`);
  }

  if (ready.length < 2) return <div className="muted small">Two ready revisions are needed to compare.</div>;
  return (
    <form onSubmit={go} className="row" style={{ alignItems: "flex-end" }}>
      <label className="field">
        Base
        <select value={base} onChange={(e) => setBase(Number(e.target.value))}>
          {ready.map((r) => (
            <option key={r.id} value={r.seq}>
              {r.seq} · {r.label}
            </option>
          ))}
        </select>
      </label>
      <label className="field">
        Head
        <select value={head} onChange={(e) => setHead(Number(e.target.value))}>
          {ready.map((r) => (
            <option key={r.id} value={r.seq}>
              {r.seq} · {r.label}
            </option>
          ))}
        </select>
      </label>
      <button className="primary" disabled={busy || base >= head}>
        Compare
      </button>
      {base >= head && <span className="small muted">base must be older than head</span>}
      {msg && <span className="small">{msg}</span>}
      <span className="small muted">
        <Link href={`/p/${slug}/a/${assemblyId}/r/${head}`}>open head in workbench</Link>
      </span>
    </form>
  );
}
