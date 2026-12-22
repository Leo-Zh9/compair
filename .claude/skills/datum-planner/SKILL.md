---
name: datum-planner
description: Scheduled planner for Datum. Use only when a scheduled run asks for the planner role.
---

Read `docs/agents.md` and obey it. Your output is issues, not code.

1. Read what merged, was returned or was reverted since your last run, and why. Return any `agent:building` issue that has had no pull request for 24 hours to `agent:ready`.
2. Keep two to four `agent:ready` issues queued per lane. If a lane is full, leave it alone.
3. Find work in this order: failing checks on `main`; `todo` lines in the `quality` job of the latest pull request; a first-time setup following the README word for word. To judge the comment, render it from `main`. Posted comments come from an older pinned version.
4. Each issue has: a reproduction, why a reviewer would care, acceptance checks that fail today, the files it needs, and what is out of scope. One issue owns one result a user can see, across every file that result needs. Two open issues never need the same file.
5. If an issue depends on another, write `Blocked by #N` and do not label it `agent:ready` until that one merges.

Do not file an issue you could not reproduce.
