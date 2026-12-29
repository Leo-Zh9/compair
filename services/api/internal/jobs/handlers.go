package jobs

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strconv"

	"github.com/jackc/pgx/v5"

	"github.com/Leo-Zh9/compair/services/api/internal/analysis"
	"github.com/Leo-Zh9/compair/services/api/internal/blob"
	"github.com/Leo-Zh9/compair/services/api/internal/diff"
	"github.com/Leo-Zh9/compair/services/api/internal/extraction"
	"github.com/Leo-Zh9/compair/services/api/internal/match"
	"github.com/Leo-Zh9/compair/services/api/internal/metrics"
	"github.com/Leo-Zh9/compair/services/api/internal/store"
)

const Topic = "compair.revisions"

// MatcherAlgo versions the Go matching and classification code; comparisons record it.
const MatcherAlgo = "1"

// persist: extraction.json -> relational rows, then compare with the previous revision.
func (r *Runner) persist(ctx context.Context, j *Job) error {
	var p struct {
		ExtractionSHA string            `json:"extraction_sha256"`
		MeshSHA       map[string]string `json:"mesh_sha"`
	}
	if err := json.Unmarshal(j.Payload, &p); err != nil {
		return fmt.Errorf("%w: %v", ErrPermanent, err)
	}
	raw, err := blob.ReadAll(ctx, r.Blobs, "extraction/"+p.ExtractionSHA)
	if err != nil {
		return err
	}
	e, err := extraction.Parse(raw)
	if err != nil {
		return fmt.Errorf("%w: %v", ErrPermanent, err)
	}
	rev := *j.RevisionID
	// Revisions are compared in order: wait while an earlier one is still importing.
	var earlier int64
	if err := r.S.Pool.QueryRow(ctx, `select coalesce(min(p.id), 0) from revisions r join revisions p on p.assembly_id = r.assembly_id
		where r.id = $1 and p.seq < r.seq and p.status = 'importing'`, rev).Scan(&earlier); err != nil {
		return err
	}
	if earlier != 0 {
		return r.S.Tx(ctx, func(tx pgx.Tx) error {
			if err := finish(ctx, tx, j, map[string]any{"waiting_for_revision": earlier}); err != nil {
				return err
			}
			_, err := tx.Exec(ctx, `insert into analysis_jobs (kind, revision_id, payload, run_after) values ('persist', $1, $2, now() + interval '2 seconds')`,
				rev, j.Payload)
			return err
		})
	}
	return r.S.Tx(ctx, func(tx pgx.Tx) error {
		var status string
		if err := tx.QueryRow(ctx, `select status from revisions where id = $1 for update`, rev).Scan(&status); err != nil {
			return err
		}
		if status == "importing" {
			if err := store.PersistExtraction(ctx, tx, rev, e, store.ArtifactInfo{MeshSHA: p.MeshSHA}); err != nil {
				return fmt.Errorf("%w: %v", ErrPermanent, err)
			}
		}
		var prev *int64
		if err := tx.QueryRow(ctx, `select p.id from revisions r join revisions p on p.assembly_id = r.assembly_id
			where r.id = $1 and p.seq < r.seq and p.status = 'ready' order by p.seq desc limit 1`, rev).Scan(&prev); err != nil && !errors.Is(err, pgx.ErrNoRows) {
			return err
		}
		if prev == nil {
			if err := store.AssignInitialParts(ctx, tx, rev); err != nil {
				return err
			}
			if _, err := store.Enqueue(ctx, tx, "analyze", &rev, nil, map[string]any{}); err != nil {
				return err
			}
		} else if _, err := store.Enqueue(ctx, tx, "compare", &rev, nil, map[string]any{"base": *prev, "head": rev}); err != nil {
			return err
		}
		if err := store.Event(ctx, tx, Topic, strconv.FormatInt(rev, 10), "revision.imported", map[string]any{
			"revision_id": rev, "definitions": len(e.Definitions), "instances": len(e.Instances)}); err != nil {
			return err
		}
		return finish(ctx, tx, j, map[string]any{"definitions": len(e.Definitions), "instances": len(e.Instances)})
	})
}

func (r *Runner) versions(ctx context.Context) (analysis.Versions, string, error) {
	rows, err := r.S.Pool.Query(ctx, `select name, version from algorithm_versions`)
	if err != nil {
		return analysis.Versions{}, "", err
	}
	m := map[string]string{}
	for rows.Next() {
		var k, v string
		if err := rows.Scan(&k, &v); err != nil {
			return analysis.Versions{}, "", err
		}
		m[k] = v
	}
	if m["interference"] == "" || m["equivalence"] == "" {
		return analysis.Versions{}, "", errors.New("no geometry worker has registered its algorithm versions yet")
	}
	var tol struct {
		LinTol float64 `json:"lin_tol"`
		VolTol float64 `json:"vol_abs_tol"`
	}
	json.Unmarshal([]byte(m["tolerances"]), &tol)
	return analysis.Versions{PartProps: m["part_props"], Interference: m["interference"], LinTol: tol.LinTol, VolTol: tol.VolTol},
		m["equivalence"], rows.Err()
}

// cacheEquivalence answers from analysis_results; it never computes.
type cacheEquivalence struct {
	got  map[string]json.RawMessage
	algo string
}

func eqKey(algo, a, b string) string { return analysis.Key("equivalence", algo, a, b) }

func (c cacheEquivalence) Compare(pairs []diff.GeomPair) (map[diff.GeomPair]diff.GeomResult, error) {
	out := map[diff.GeomPair]diff.GeomResult{}
	for _, p := range pairs {
		raw, ok := c.got[eqKey(c.algo, p.Base, p.Head)]
		if !ok {
			return nil, fmt.Errorf("equivalence result missing for %s", p.Base[:12])
		}
		var g diff.GeomResult
		if err := json.Unmarshal(raw, &g); err != nil {
			return nil, err
		}
		out[p] = g
	}
	return out, nil
}

// compare matches two revisions. Exact geometry checks it needs are handed to a
// geometry worker, which re-enqueues this job when they are cached.
func (r *Runner) compare(ctx context.Context, j *Job) error {
	var p struct{ Base, Head int64 }
	if err := json.Unmarshal(j.Payload, &p); err != nil {
		return fmt.Errorf("%w: %v", ErrPermanent, err)
	}
	var exists bool
	r.S.Pool.QueryRow(ctx, `select exists (select 1 from comparisons where base_revision_id = $1 and head_revision_id = $2 and matcher = 'combined' and algo = $3)`,
		p.Base, p.Head, MatcherAlgo).Scan(&exists)
	if exists {
		return r.S.Tx(ctx, func(tx pgx.Tx) error { return finish(ctx, tx, j, map[string]any{"skipped": "comparison exists"}) })
	}
	_, eqAlgo, err := r.versions(ctx)
	if err != nil {
		return err
	}
	b, err := store.Load(ctx, r.S.Pool, p.Base)
	if err != nil {
		return err
	}
	h, err := store.Load(ctx, r.S.Pool, p.Head)
	if err != nil {
		return err
	}
	m := match.Match(b.Graph, h.Graph, match.Combined)
	type task struct {
		Key  string `json:"key"`
		Base string `json:"base"`
		Head string `json:"head"`
		Algo string `json:"algo"`
	}
	var tasks []task
	var keys []string
	seen := map[string]bool{}
	for _, dm := range m.Defs {
		if dm.Status != "matched" {
			continue
		}
		db, dh := b.Graph.Defs[dm.Base], h.Graph.Defs[dm.Head]
		if db.Kind == "part" && dh.Kind == "part" && db.Geometry != dh.Geometry {
			k := eqKey(eqAlgo, db.Geometry, dh.Geometry)
			if !seen[k] {
				seen[k] = true
				tasks = append(tasks, task{k, db.Geometry, dh.Geometry, eqAlgo})
				keys = append(keys, k)
			}
		}
	}
	got, err := (&analysis.PGCache{Pool: r.S.Pool}).Get(keys)
	if err != nil {
		return err
	}
	if len(got) < len(keys) {
		var missing []task
		for _, t := range tasks {
			if _, ok := got[t.Key]; !ok {
				missing = append(missing, t)
			}
		}
		return r.S.Tx(ctx, func(tx pgx.Tx) error {
			next := map[string]any{"kind": "compare", "revision_id": p.Head, "payload": p}
			if _, err := store.Enqueue(ctx, tx, "equivalence", &p.Head, nil, map[string]any{"pairs": missing, "next": next}); err != nil {
				return err
			}
			return finish(ctx, tx, j, map[string]any{"deferred": len(missing)})
		})
	}
	rep, err := diff.Compute(b.Graph, h.Graph, m, cacheEquivalence{got, eqAlgo})
	if err != nil {
		return err
	}
	return r.S.Tx(ctx, func(tx pgx.Tx) error {
		cmp, err := store.SaveComparison(ctx, tx, b, h, m, rep, MatcherAlgo)
		if err != nil {
			return err
		}
		key := strconv.FormatInt(p.Head, 10)
		if err := store.Event(ctx, tx, Topic, key, "changes.identified", map[string]any{
			"revision_id": p.Head, "base_revision_id": p.Base, "comparison_id": cmp, "counts": rep.Counts}); err != nil {
			return err
		}
		if len(rep.Changes) > 0 {
			if err := store.Event(ctx, tx, Topic, key, "review.required", map[string]any{
				"revision_id": p.Head, "comparison_id": cmp, "changes": len(rep.Changes)}); err != nil {
				return err
			}
		}
		if _, err := store.Enqueue(ctx, tx, "analyze", &p.Head, &cmp, map[string]any{"comparison_id": cmp}); err != nil {
			return err
		}
		return finish(ctx, tx, j, map[string]any{"comparison_id": cmp, "changes": len(rep.Changes)})
	})
}

// analyze plans the revision's geometry analysis incrementally. Misses go to a
// geometry worker job, which re-enqueues this job; the second pass finds every
// result cached and writes the findings.
func (r *Runner) analyze(ctx context.Context, j *Job) error {
	var p struct {
		ComparisonID int64           `json:"comparison_id"`
		Round        int             `json:"round"`
		FirstPass    *analysis.Stats `json:"first_pass,omitempty"`
	}
	json.Unmarshal(j.Payload, &p)
	rev := *j.RevisionID
	v, _, err := r.versions(ctx)
	if err != nil {
		return err
	}
	h, err := store.Load(ctx, r.S.Pool, rev)
	if err != nil {
		return err
	}
	var prior *analysis.Prior
	if p.ComparisonID != 0 {
		prior, err = r.prior(ctx, p.ComparisonID, h)
		if err != nil {
			return err
		}
	}
	cache := &analysis.PGCache{Pool: r.S.Pool, JobID: &j.ID}
	opts := analysis.Options{Mode: analysis.Incremental, Versions: v, Prior: prior, Defer: p.Round == 0}
	out, err := analysis.Run(h.Graph, cache, nil, opts)
	if err != nil {
		return err
	}
	metrics.CacheLookups.WithLabelValues("hit").Add(float64(out.Stats.CacheHits))
	metrics.CacheLookups.WithLabelValues("miss").Add(float64(out.Stats.CacheMisses))
	if out.Pending != nil {
		return r.S.Tx(ctx, func(tx pgx.Tx) error {
			st := out.Stats
			next := map[string]any{"kind": "analyze", "revision_id": rev, "comparison_id": nullable(p.ComparisonID),
				"payload": map[string]any{"comparison_id": p.ComparisonID, "round": 1, "first_pass": st}}
			type part struct {
				analysis.PartTask
				Algo string `json:"algo"`
			}
			type pair struct {
				analysis.PairTask
				Algo string `json:"algo"`
			}
			var parts []part
			for _, t := range out.Pending.Parts {
				parts = append(parts, part{t, v.PartProps})
			}
			var pairs []pair
			for _, t := range out.Pending.Pairs {
				pairs = append(pairs, pair{t, v.Interference})
			}
			if _, err := store.Enqueue(ctx, tx, "geometry_batch", &rev, nil, map[string]any{"parts": parts, "pairs": pairs, "next": next}); err != nil {
				return err
			}
			return finish(ctx, tx, j, map[string]any{"deferred_parts": len(parts), "deferred_pairs": len(pairs)})
		})
	}
	stats := out.Stats
	if p.FirstPass != nil {
		stats = *p.FirstPass // the pass that decided what to compute
	}
	return r.S.Tx(ctx, func(tx pgx.Tx) error {
		pairs := make([][3]string, 0, len(out.Pairs))
		for _, pr := range out.Pairs {
			pairs = append(pairs, [3]string{pr.A, pr.B, pr.Key})
		}
		sb, _ := json.Marshal(stats)
		pb, _ := json.Marshal(pairs)
		var aid int64
		if err := tx.QueryRow(ctx, `insert into revision_analyses (revision_id, job_id, mode, stats, pairs) values ($1, $2, 'incremental', $3, $4) returning id`,
			rev, j.ID, sb, pb).Scan(&aid); err != nil {
			return err
		}
		counts := map[string]int{}
		for _, pr := range out.Pairs {
			counts[pr.Result.State]++
			if pr.Result.State == "clear" {
				continue
			}
			if _, err := tx.Exec(ctx, `insert into interference_findings (analysis_id, revision_id, a_path, b_path, a_version_id, b_version_id, state, common_volume, min_distance, result_id)
				values ($1, $2, $3, $4, $5, $6, $7, $8, $9, (select id from analysis_results where cache_key = $10))`,
				aid, rev, pr.A, pr.B, h.VersionID[pr.DefA], h.VersionID[pr.DefB], pr.Result.State, pr.Result.CommonVolume, pr.Result.MinDistance, pr.Key); err != nil {
				return err
			}
		}
		if err := store.Event(ctx, tx, Topic, strconv.FormatInt(rev, 10), "analysis.completed", map[string]any{
			"revision_id": rev, "analysis_id": aid, "states": counts, "cache_hits": stats.CacheHits, "cache_misses": stats.CacheMisses}); err != nil {
			return err
		}
		return finish(ctx, tx, j, map[string]any{"analysis_id": aid, "states": counts})
	})
}

func nullable(v int64) any {
	if v == 0 {
		return nil
	}
	return v
}

// prior rebuilds the base revision's candidate pairs and maps them onto the head.
func (r *Runner) prior(ctx context.Context, cmp int64, h *store.Loaded) (*analysis.Prior, error) {
	var base int64
	if err := r.S.Pool.QueryRow(ctx, `select base_revision_id from comparisons where id = $1`, cmp).Scan(&base); err != nil {
		return nil, err
	}
	var raw []byte
	err := r.S.Pool.QueryRow(ctx, `select pairs from revision_analyses where revision_id = $1 order by id desc limit 1`, base).Scan(&raw)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil // base never analysed: plan from scratch
	}
	if err != nil {
		return nil, err
	}
	var pairs [][3]string
	if err := json.Unmarshal(raw, &pairs); err != nil {
		return nil, err
	}
	b, err := store.Load(ctx, r.S.Pool, base)
	if err != nil {
		return nil, err
	}
	out := &analysis.Output{}
	for _, p := range pairs {
		out.Pairs = append(out.Pairs, analysis.PairOutcome{A: p[0], B: p[1], Key: p[2]})
	}
	m := match.Match(b.Graph, h.Graph, match.Combined)
	return analysis.PriorFrom(b.Graph, h.Graph, m, out, 200000)
}
