import json, sys, statistics
p = sys.argv[1]
d = json.load(open(p))
runs = [r for r in d["runs"] if not r["warmup"]]
def stat(vals, fmt):
    vals = [v for v in vals if v is not None]
    if not vals: return "n/a"
    return f"{fmt(statistics.median(vals))} ({fmt(min(vals))}–{fmt(max(vals))})"
MiB = 2**20
rows = []
for w in ["L", "M"]:
    for v in ["optimised", "baseline"]:
        rs = [r for r in runs if r["workload"] == w and r["variant"] == v]
        if not rs: continue
        rows.append((w, v, len(rs), rs))
print("| workload | variant | runs | occurrences drawn | tree rows in DOM | initial load ms | JS heap at load MiB | JS heap after GC MiB | orbit fps | main-thread render ms/frame | selection latency ms | bytes transferred MiB |")
print("|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|")
for w, v, n, rs in rows:
    print(f"| {w} | {v} | {n} | {rs[0]['drawn']} | {stat([r['rows'] for r in rs], lambda x: f'{x:.0f}')} | "
          f"{stat([r['loadMs'] for r in rs], lambda x: f'{x:.0f}')} | "
          f"{stat([r['heapAtLoad']/MiB for r in rs], lambda x: f'{x:.1f}')} | "
          f"{stat([r['heapAfterGc']/MiB for r in rs], lambda x: f'{x:.1f}')} | "
          f"{stat([r['fps'] for r in rs], lambda x: f'{x:.1f}')} | "
          f"{stat([r['renderMsPerFrame'] for r in rs], lambda x: f'{x:.2f}')} | "
          f"{stat([r['selectionMs'] for r in rs], lambda x: f'{x:.1f}')} | "
          f"{stat([r['bytes']['transfer']/MiB for r in rs], lambda x: f'{x:.3f}')} |")
print()
for w in ["L", "M"]:
    ds = {r["variant"]: r["digest"] for r in d["runs"] if r["workload"] == w}
    dig = {r["digest"] for r in d["runs"] if r["workload"] == w}
    print(w, "distinct scene digests across all runs:", len(dig), {r['variant']: r['digestCount'] for r in d['runs'] if r['workload']==w}, "selectedOk all:", all(r["selectedOk"] for r in d["runs"] if r["workload"]==w), "keys:", {r["selectedKey"] for r in d["runs"] if r["workload"]==w})
