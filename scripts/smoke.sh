#!/usr/bin/env bash
# Pushes a controlled revision pair through the running Compose stack and checks the
# change report against the fixture's ground truth. Needs `make up` first.
set -euo pipefail
cd "$(dirname "$0")/.."
WEB=${WEB:-http://localhost:${WEB_PORT:-13000}}
API=${API:-http://localhost:${API_PORT:-18080}}
PAIR=${PAIR:-c13_combined}
SLUG="smoke-$(date +%s)"

post_json() { curl -fsS -X POST -H 'content-type: application/json' -d "$2" "$WEB$1"; }
upload() {
  curl -fsS -X POST -H 'content-type: application/octet-stream' -H "x-compair-label: $2" \
    -H "x-compair-filename: $(basename "$3")" --data-binary @"$3" "$WEB/api/assemblies/$1/revisions"
}

post_json /api/projects "{\"slug\":\"$SLUG\",\"name\":\"smoke\"}" >/dev/null
ASM=$(post_json "/api/projects/$SLUG/assemblies" '{"name":"gantry"}' | python3 -c 'import json,sys; print(json.load(sys.stdin)["id"])')
upload "$ASM" base "fixtures/controlled/$PAIR/base.step" >/dev/null
sleep 2
HEAD=$(upload "$ASM" head "fixtures/controlled/$PAIR/head.step" | python3 -c 'import json,sys; d=json.load(sys.stdin); print(d.get("revisionId") or d.get("id") or d["revision"]["id"])')
echo "uploaded revision $HEAD to assembly $ASM; waiting for the pipeline"

for _ in $(seq 1 120); do
  STATE=$(curl -fsS "$API/api/revisions/$HEAD/state")
  CMP=$(python3 -c 'import json,sys; print(json.loads(sys.argv[1]).get("comparison_id") or "")' "$STATE")
  DONE=$(python3 -c 'import json,sys; s=json.loads(sys.argv[1]); print(int(bool(s.get("analysis")) and all(j["state"] in ("succeeded",) for j in s["jobs"])))' "$STATE")
  if [ -n "$CMP" ] && [ "$DONE" = 1 ]; then break; fi
  sleep 2
done
[ -n "$CMP" ] || { echo "no comparison after 240 s"; echo "$STATE"; exit 1; }
curl -fsS "$API/api/comparisons/$CMP/report" > ".data/smoke-report.json"
python3 - "$PAIR" <<'PY'
import json, sys, collections
pair = sys.argv[1]
truth = json.load(open(f"fixtures/controlled/{pair}/truth.json"))
report = json.load(open(".data/smoke-report.json"))
want = collections.Counter(e["category"] for e in truth["expected"])
got = collections.Counter(c["category"] for c in report["changes"])
print("expected", dict(want))
print("reported", dict(got))
if want != got:
    sys.exit("change categories differ from the fixture's ground truth")
print("smoke ok: comparison", report["comparison_id"], "matches ground truth by category")
PY
