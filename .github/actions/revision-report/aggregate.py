#!/usr/bin/env python3
"""Wrap per-file JSON reports with the Git revisions and paths they came from."""

import json
import os
import sys
from pathlib import Path


base, head, metadata, report_dir, output, *limit = sys.argv[1:]
fields = Path(metadata).read_bytes().split(b"\0")
if fields and fields[-1] == b"":
    fields.pop()
if len(fields) % 6:
    raise SystemExit("invalid Datum report metadata")

records = []
for offset in range(0, len(fields), 6):
    status, base_path, head_path, json_name, state, reason = fields[offset : offset + 6]
    status = os.fsdecode(status)
    base_path = os.fsdecode(base_path) or None
    head_path = os.fsdecode(head_path) or None
    json_name = os.fsdecode(json_name)
    record = {
        "fileStatus": status,
        "basePath": base_path,
        "headPath": head_path,
        "state": os.fsdecode(state),
    }
    if reason:
        record["reason"] = os.fsdecode(reason)
    if json_name:
        with (Path(report_dir) / json_name).open(encoding="utf-8") as report_file:
            record["report"] = json.load(report_file)
    records.append(record)

payload = {
    "schemaVersion": 1,
    "tool": "Datum CAD Review",
    "baseCommit": base,
    "headCommit": head,
    "files": records,
}
if limit:
    payload["timeLimitSeconds"] = int(limit[0])  # only when it was not enough
Path(output).write_text(json.dumps(payload, indent=2) + "\n", encoding="utf-8")
