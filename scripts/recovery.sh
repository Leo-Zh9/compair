#!/usr/bin/env bash
# Interrupts a geometry worker mid-extraction and checks that the job is redone by
# another worker and that the stale worker cannot write when it comes back.
# Needs `make up` and .data/datasets (make datasets).
set -euo pipefail
cd "$(dirname "$0")/.."
WEB=${WEB:-http://localhost:${WEB_PORT:-13000}}
FILE=${FILE:-.data/datasets/jubilee-groovemount/base.step}
psql_() { docker compose exec -T postgres psql -U compair -d compair -tA -c "$1"; }
SLUG="recovery-$(date +%s)"
curl -fsS -X POST -H 'content-type: application/json' -d "{\"slug\":\"$SLUG\",\"name\":\"recovery\"}" "$WEB/api/projects" >/dev/null
ASM=$(curl -fsS -X POST -H 'content-type: application/json' -d '{"name":"groovemount"}' "$WEB/api/projects/$SLUG/assemblies" | python3 -c 'import json,sys; print(json.load(sys.stdin)["id"])')
REV=$(curl -fsS -X POST -H 'content-type: application/octet-stream' -H 'x-compair-label: base' -H 'x-compair-filename: base.step' \
  --data-binary @"$FILE" "$WEB/api/assemblies/$ASM/revisions" | python3 -c 'import json,sys; print(json.load(sys.stdin)["revisionId"])')
echo "revision $REV uploaded"
for _ in $(seq 1 60); do
  OWNER=$(psql_ "select worker_id from analysis_jobs where revision_id = $REV and kind = 'extract' and state = 'running'")
  [ -n "$OWNER" ] && break; sleep 0.5
done
HOST=${OWNER%-*}
CID=$(docker ps -q --filter "label=com.docker.compose.project=compair" --filter "label=com.docker.compose.service=worker" | while read c; do
  [ "$(docker inspect -f '{{.Config.Hostname}}' "$c")" = "$HOST" ] && echo "$c"; done)
echo "extract job claimed by $OWNER; pausing container $CID"
docker pause "$CID" >/dev/null
T0=$(date +%s)
for _ in $(seq 1 120); do
  S=$(psql_ "select state || ' attempt ' || attempts || ' ' || coalesce(worker_id, '') from analysis_jobs where revision_id = $REV and kind = 'extract'")
  case "$S" in succeeded*) break;; esac; sleep 2
done
echo "after $(( $(date +%s) - T0 )) s: extract $S"
docker unpause "$CID" >/dev/null
sleep 25
echo "paused worker log:"; docker logs --since 2m "$CID" 2>&1 | grep -E "lease lost|job succeeded|job claimed" | tail -3
echo "revision: $(psql_ "select status from revisions where id = $REV")"
echo "jobs: $(psql_ "select string_agg(kind || ':' || state || ':' || attempts, ' ' order by id) from analysis_jobs where revision_id = $REV")"
echo "definitions: $(psql_ "select count(*) from part_versions where revision_id = $REV"), instances: $(psql_ "select count(*) from component_instances where revision_id = $REV")"
echo "extraction artifacts linked: $(psql_ "select count(*) from revisions where id = $REV and extraction_artifact_id is not null")"
