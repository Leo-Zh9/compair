"""Job worker. Claims geometry jobs from PostgreSQL, runs them, and writes results.

Protocol (db/migrations/0001_functions.sql): a claim returns a fresh owner token and
a lease. A heartbeat thread renews the lease. Completion, the follow-up job and the
outbox event commit in one transaction, and only while the token still owns the job,
so a worker whose lease was taken over cannot write anything.
"""

from __future__ import annotations

import hashlib
import json
import logging
import os
import resource
import shutil
import signal
import socket
import subprocess
import sys
import tempfile
import threading
import time

import psycopg
import psycopg.rows
from prometheus_client import Counter, Gauge, Histogram, start_http_server
from psycopg.types.json import Jsonb

from . import limits
from .storage import open_store

LOG = logging.getLogger("compair.worker")
KINDS = ["extract", "geometry_batch", "equivalence"]
LEASE_S = int(os.environ.get("COMPAIR_LEASE_S", 60))

JOBS = Counter("compair_worker_jobs_total", "Jobs finished", ["kind", "outcome"])
JOB_SECONDS = Histogram("compair_worker_job_seconds", "Job duration", ["kind"],
                        buckets=(0.1, 0.5, 1, 2, 5, 10, 30, 60, 120, 300, 600))
IMPORT_SECONDS = Histogram("compair_cad_import_seconds", "STEP extraction duration",
                           buckets=(0.1, 0.5, 1, 2, 5, 10, 30, 60, 120, 300))
GEOM_FAILURES = Counter("compair_geometry_operation_failures_total", "Inconclusive geometry operations", ["op"])
RUNNING = Gauge("compair_worker_running_jobs", "Jobs currently running")


class JobLost(Exception):
    """The lease was taken over; nothing from this attempt may be written."""


class Permanent(Exception):
    def __init__(self, code: str, message: str):
        super().__init__(message)
        self.code, self.message = code, message


def log(level, msg, **fields):
    LOG.log(level, json.dumps({"msg": msg, **fields}, default=str))


def register_versions(conn):
    with conn.transaction():
        for name, version in limits.ALGO_VERSIONS.items():
            conn.execute("""insert into algorithm_versions (name, version) values (%s, %s)
                on conflict (name) do update set version = excluded.version, updated_at = now()""", (name, version))
        conn.execute("""insert into algorithm_versions (name, version) values ('tolerances', %s)
            on conflict (name) do update set version = excluded.version, updated_at = now()""",
                     (json.dumps({"lin_tol": limits.LIN_TOL, "vol_abs_tol": limits.VOL_ABS_TOL}),))


class Heartbeat(threading.Thread):
    def __init__(self, dsn, job_id, token):
        super().__init__(daemon=True)
        self.dsn, self.job_id, self.token = dsn, job_id, token
        self.stop = threading.Event()
        self.lost = False

    def run(self):
        with psycopg.connect(self.dsn, autocommit=True) as c:
            while not self.stop.wait(LEASE_S / 3):
                ok = c.execute("select compair_heartbeat(%s, %s, %s)", (self.job_id, self.token, LEASE_S)).fetchone()[0]
                if not ok:
                    self.lost = True
                    return


def finish(conn, job, result, next_job=None, events=(), extra=None):
    """Complete the job, enqueue its follow-up and write events atomically. extra()
    runs in the same transaction after ownership is confirmed."""
    with conn.transaction():
        ok = conn.execute("select compair_complete_job(%s, %s, %s)", (job["id"], job["owner_token"], Jsonb(result))).fetchone()[0]
        if not ok:
            raise JobLost()
        if extra:
            extra()
        if next_job:
            conn.execute("""insert into analysis_jobs (kind, revision_id, comparison_id, payload) values (%s, %s, %s, %s)
                on conflict (revision_id, kind) where state in ('queued', 'running') and revision_id is not null do nothing""",
                         (next_job["kind"], next_job.get("revision_id"), next_job.get("comparison_id"),
                          Jsonb(next_job.get("payload", {}))))
        for topic, key, etype, payload in events:
            conn.execute("""insert into outbox (topic, key, event_type, schema_version, payload) values (%s, %s, %s, 1, %s)""",
                         (topic, key, etype, Jsonb(payload)))


def limit_resources():
    resource.setrlimit(resource.RLIMIT_CPU, (limits.PARSE_TIMEOUT_S, limits.PARSE_TIMEOUT_S + 5))
    if sys.platform.startswith("linux"):
        resource.setrlimit(resource.RLIMIT_AS, (limits.PARSE_MEMORY_BYTES, limits.PARSE_MEMORY_BYTES))


def run_extract(conn, store, job, work):
    p = job["payload"]
    rev = job["revision_id"]
    step = os.path.join(work, "source.step")
    store.get_file(p["source_key"], step)
    out = os.path.join(work, "out")
    t0 = time.perf_counter()
    # Parsing runs in a child process with CPU and memory limits, so a hostile or
    # broken file cannot take the worker down with it.
    proc = subprocess.run([sys.executable, "-m", "compair_geom.cli", "extract", step, out],
                          capture_output=True, text=True, timeout=limits.PARSE_TIMEOUT_S + 30,
                          preexec_fn=limit_resources)
    IMPORT_SECONDS.observe(time.perf_counter() - t0)
    if proc.returncode != 0:
        last = (proc.stdout.strip().splitlines() or [""])[-1]
        try:
            err = json.loads(last)["error"]
        except Exception:
            err = {"code": "extract_crashed", "message": f"exit {proc.returncode}: {proc.stderr[-400:]}"}
        raise Permanent(err["code"], err["message"])

    mesh_sha = {}
    with conn.transaction():
        for name in sorted(os.listdir(os.path.join(out, "geom"))):
            brep_sha = name.removesuffix(".brep")
            path = os.path.join(out, "geom", name)
            put_artifact(conn, store, "brep", path, "application/octet-stream", sha=brep_sha)
            glb = os.path.join(out, "mesh", brep_sha + ".glb")
            if os.path.exists(glb):
                mesh_sha[brep_sha] = put_artifact(conn, store, "glb", glb, "model/gltf-binary")
        ext_sha = put_artifact(conn, store, "extraction", os.path.join(out, "extraction.json"), "application/json")
    with open(os.path.join(out, "extraction.json")) as f:
        doc = json.load(f)
    result = {"extraction_sha256": ext_sha, "definitions": len(doc["definitions"]), "instances": len(doc["instances"]),
              "timing_s": doc["timing_s"]}
    def link():
        conn.execute("""update revisions set extraction_artifact_id =
            (select id from artifacts where kind = 'extraction' and sha256 = %s) where id = %s""", (ext_sha, rev))

    finish(conn, job, result, extra=link,
           next_job={"kind": "persist", "revision_id": rev, "payload": {"extraction_sha256": ext_sha, "mesh_sha": mesh_sha}},
           events=[("compair.revisions", str(rev), "geometry.extracted", {"revision_id": rev, **result})])


def sha_file(path):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def put_artifact(conn, store, kind, path, ctype, sha=None):
    sha = sha or sha_file(path)
    key = f"{kind}/{sha}"
    store.put_file(key, path, ctype)
    conn.execute("""insert into artifacts (kind, sha256, bytes, storage_key, content_type) values (%s, %s, %s, %s, %s)
        on conflict (kind, sha256) do nothing""", (kind, sha, os.path.getsize(path), key, ctype))
    return sha


def fetch_breps(store, shas, cache_dir):
    os.makedirs(cache_dir, exist_ok=True)
    for s in sorted(set(shas)):
        dst = os.path.join(cache_dir, f"{s}.brep")
        if not os.path.exists(dst):
            store.get_file(f"brep/{s}", dst)
    return [cache_dir]


def check_versions(tasks, field, name):
    want = limits.ALGO_VERSIONS[name]
    for t in tasks:
        if t.get(field, want) != want:
            raise Permanent("version_skew", f"task keyed for {name} {t.get(field)}, worker implements {want}")


def store_results(conn, job, rows):
    from .cli import _finite

    rows = [(k, t, a, _finite(i), _finite(r), m) for k, t, a, i, r, m in rows]
    conn.execute("""insert into analysis_results (cache_key, analysis_type, algo, inputs, result, job_id, compute_ms)
        select k, t, a, i, r, %s, m from unnest(%s::text[], %s::text[], %s::text[], %s::jsonb[], %s::jsonb[], %s::float8[]) as u(k, t, a, i, r, m)
        on conflict (cache_key) do nothing""",
                 (job["id"], [r[0] for r in rows], [r[1] for r in rows], [r[2] for r in rows],
                  [Jsonb(r[3]) for r in rows], [Jsonb(r[4]) for r in rows], [r[5] for r in rows]))


def run_geometry_batch(conn, store, job, cache_dir):
    from .cli import ShapeCache
    from .interference import check
    from .props import part_properties
    import numpy as np

    p = job["payload"]
    parts, pairs = p.get("parts", []), p.get("pairs", [])
    check_versions(parts, "algo", "part_props")
    check_versions(pairs, "algo", "interference")
    shapes = ShapeCache(fetch_breps(store, [t["geometry"] for t in parts] + [t["a"] for t in pairs] + [t["b"] for t in pairs], cache_dir))
    rows, ops = [], {"boolean": 0, "distance": 0, "inconclusive": 0}
    for t in parts:
        t0 = time.perf_counter()
        props = part_properties(shapes.shape(t["geometry"]))
        rows.append((t["key"], "part_props", limits.ALGO_VERSIONS["part_props"], t, props, (time.perf_counter() - t0) * 1000))
    for t in pairs:
        t0 = time.perf_counter()
        r = check(shapes.shape(t["a"]), shapes.shape(t["b"]), np.array(t["relative"], dtype=float).reshape(4, 4))
        r["booleans"], r["distances"] = r["ops"]["boolean"], r["ops"]["distance"]
        ops["boolean"] += r["booleans"]
        ops["distance"] += r["distances"]
        if r["state"] == "inconclusive":
            ops["inconclusive"] += 1
            GEOM_FAILURES.labels("interference").inc()
            continue  # not cached; the planner will see it as a miss and report it
        rows.append((t["key"], "interference", limits.ALGO_VERSIONS["interference"], t, r, (time.perf_counter() - t0) * 1000))
    with conn.transaction():
        store_results(conn, job, rows)
    finish(conn, job, {"parts": len(parts), "pairs": len(pairs), "ops": ops}, next_job=p.get("next"))


def run_equivalence(conn, store, job, cache_dir):
    from .cli import ShapeCache
    from .equivalence import compare

    p = job["payload"]
    check_versions(p["pairs"], "algo", "equivalence")
    shapes = ShapeCache(fetch_breps(store, [t["base"] for t in p["pairs"]] + [t["head"] for t in p["pairs"]], cache_dir))
    rows = []
    for t in p["pairs"]:
        t0 = time.perf_counter()
        r = compare(shapes.shape(t["base"]), shapes.prop(t["base"]), t["base"], shapes.shape(t["head"]), shapes.prop(t["head"]), t["head"])
        rows.append((t["key"], "equivalence", limits.ALGO_VERSIONS["equivalence"], t, r, (time.perf_counter() - t0) * 1000))
    with conn.transaction():
        store_results(conn, job, rows)
    finish(conn, job, {"pairs": len(rows)}, next_job=p.get("next"))


def fail(conn, job, code, message, retryable):
    with conn.transaction():
        state = conn.execute("select compair_fail_job(%s, %s, %s, %s)",
                             (job["id"], job["owner_token"], Jsonb({"code": code, "message": message}), retryable)).fetchone()[0]
        if state == "dead" and job["kind"] == "extract":
            conn.execute("update revisions set status = 'failed', import_error = %s where id = %s",
                         (Jsonb({"code": code, "message": message}), job["revision_id"]))
        if state == "dead":
            conn.execute("""insert into outbox (topic, key, event_type, schema_version, payload) values ('compair.revisions', %s, 'analysis.failed', 1, %s)""",
                         (str(job["revision_id"]), Jsonb({"revision_id": job["revision_id"], "job_id": job["id"], "kind": job["kind"], "code": code})))
    return state


def run():
    logging.basicConfig(level=logging.INFO, format="%(message)s")
    dsn = os.environ["DATABASE_URL"]
    store = open_store(os.environ.get("COMPAIR_STORAGE", "file:///tmp/compair-blobs"))
    worker = os.environ.get("COMPAIR_WORKER_ID", f"{socket.gethostname()}-{os.getpid()}")
    cache_dir = os.environ.get("COMPAIR_BREP_CACHE", os.path.join(tempfile.gettempdir(), "compair-brep-cache"))
    start_http_server(int(os.environ.get("COMPAIR_METRICS_PORT", 9101)))
    stopping = threading.Event()
    signal.signal(signal.SIGTERM, lambda *_: stopping.set())
    with psycopg.connect(dsn, autocommit=True) as conn:
        register_versions(conn)
        log(logging.INFO, "worker started", worker=worker, kinds=KINDS)
        while not stopping.is_set():
            with conn.cursor(row_factory=psycopg.rows.dict_row) as cur:
                job = cur.execute("select * from compair_claim_job(%s, %s, %s)", (KINDS, worker, LEASE_S)).fetchone()
            if job is None:
                stopping.wait(1.0)
                continue
            fields = {"job_id": job["id"], "kind": job["kind"], "revision_id": job["revision_id"], "attempt": job["attempts"]}
            log(logging.INFO, "job claimed", **fields)
            hb = Heartbeat(dsn, job["id"], job["owner_token"])
            hb.start()
            RUNNING.inc()
            work = tempfile.mkdtemp(prefix="compair-job-")
            t0 = time.perf_counter()
            try:
                if job["kind"] == "extract":
                    run_extract(conn, store, job, work)
                elif job["kind"] == "geometry_batch":
                    run_geometry_batch(conn, store, job, cache_dir)
                else:
                    run_equivalence(conn, store, job, cache_dir)
                JOBS.labels(job["kind"], "succeeded").inc()
                log(logging.INFO, "job succeeded", ms=round((time.perf_counter() - t0) * 1000), **fields)
            except JobLost:
                JOBS.labels(job["kind"], "lost").inc()
                log(logging.WARNING, "lease lost; results discarded", **fields)
            except Permanent as e:
                state = fail(conn, job, e.code, e.message, retryable=False)
                JOBS.labels(job["kind"], state).inc()
                log(logging.WARNING, "job failed", code=e.code, state=state, **fields)
            except Exception as e:  # transient: retried with backoff
                state = fail(conn, job, type(e).__name__, str(e)[:500], retryable=True)
                JOBS.labels(job["kind"], state).inc()
                log(logging.ERROR, "job error", error=type(e).__name__, state=state, **fields)
            finally:
                hb.stop.set()
                RUNNING.dec()
                JOB_SECONDS.labels(job["kind"]).observe(time.perf_counter() - t0)
                shutil.rmtree(work, ignore_errors=True)
