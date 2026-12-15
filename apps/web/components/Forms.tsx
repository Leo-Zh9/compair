"use client";
import { useRouter } from "next/navigation";
import { useState } from "react";
import type {
  ApiError,
  CreateAssemblyRequest,
  CreateAssemblyResponse,
  CreateProjectRequest,
  CreateProjectResponse,
} from "@/lib/contracts";

export async function postJson<Req, Res>(url: string, body: Req): Promise<{ ok: true; data: Res } | { ok: false; status: number; error: ApiError }> {
  const res = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const json = await res.json().catch(() => null);
  if (!res.ok) return { ok: false, status: res.status, error: json?.code ? json : { code: `http_${res.status}`, message: res.statusText } };
  return { ok: true, data: json as Res };
}

export function CreateProjectForm() {
  const router = useRouter();
  const [name, setName] = useState("");
  const [slug, setSlug] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const autoSlug = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 63);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const r = await postJson<CreateProjectRequest, CreateProjectResponse>("/api/projects", { name, slug: slug || autoSlug });
    setBusy(false);
    if (!r.ok) return setError(r.error.message);
    setName("");
    setSlug("");
    router.push(`/p/${r.data.slug}`);
  }

  return (
    <form onSubmit={submit} className="row" style={{ alignItems: "flex-end" }}>
      <label className="field">
        Project name
        <input type="text" value={name} onChange={(e) => setName(e.target.value)} required />
      </label>
      <label className="field">
        Slug
        <input type="text" value={slug} placeholder={autoSlug} onChange={(e) => setSlug(e.target.value)} />
      </label>
      <button className="primary" disabled={busy || !name.trim()}>
        Create project
      </button>
      {error && <span className="error">{error}</span>}
    </form>
  );
}

export function CreateAssemblyForm({ slug }: { slug: string }) {
  const router = useRouter();
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const r = await postJson<CreateAssemblyRequest, CreateAssemblyResponse>(`/api/projects/${slug}/assemblies`, { name });
    setBusy(false);
    if (!r.ok) return setError(r.error.message);
    setName("");
    router.push(`/p/${slug}/a/${r.data.id}`);
  }

  return (
    <form onSubmit={submit} className="row" style={{ alignItems: "flex-end" }}>
      <label className="field">
        Assembly name
        <input type="text" value={name} onChange={(e) => setName(e.target.value)} required />
      </label>
      <button className="primary" disabled={busy || !name.trim()}>
        Create assembly
      </button>
      {error && <span className="error">{error}</span>}
    </form>
  );
}
