// Package store reads and writes revision state in PostgreSQL.
package store

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/Leo-Zh9/compair/services/api/internal/diff"
	"github.com/Leo-Zh9/compair/services/api/internal/extraction"
	"github.com/Leo-Zh9/compair/services/api/internal/graph"
	"github.com/Leo-Zh9/compair/services/api/internal/match"
)

type Store struct{ Pool *pgxpool.Pool }

// Querier is a pool or a transaction.
type Querier interface {
	Exec(ctx context.Context, sql string, args ...any) (pgconnTag, error)
}

type pgconnTag = interface{ RowsAffected() int64 }

func New(ctx context.Context, url string) (*Store, error) {
	cfg, err := pgxpool.ParseConfig(url)
	if err != nil {
		return nil, err
	}
	p, err := pgxpool.NewWithConfig(ctx, cfg)
	if err != nil {
		return nil, err
	}
	return &Store{Pool: p}, p.Ping(ctx)
}

func (s *Store) Tx(ctx context.Context, f func(pgx.Tx) error) error {
	return pgx.BeginFunc(ctx, s.Pool, f)
}

// Enqueue inserts a job in the caller's transaction.
func Enqueue(ctx context.Context, tx pgx.Tx, kind string, revision, comparison *int64, payload any) (int64, error) {
	b, err := json.Marshal(payload)
	if err != nil {
		return 0, err
	}
	var id int64
	err = tx.QueryRow(ctx, `insert into analysis_jobs (kind, revision_id, comparison_id, payload) values ($1, $2, $3, $4)
		on conflict (revision_id, kind) where state in ('queued', 'running') and revision_id is not null do nothing
		returning id`, kind, revision, comparison, b).Scan(&id)
	if errors.Is(err, pgx.ErrNoRows) {
		return 0, nil // an equivalent job is already queued or running
	}
	return id, err
}

// Event writes an integration event to the outbox in the caller's transaction.
func Event(ctx context.Context, tx pgx.Tx, topic, key, eventType string, payload any) error {
	b, err := json.Marshal(payload)
	if err != nil {
		return err
	}
	_, err = tx.Exec(ctx, `insert into outbox (topic, key, event_type, schema_version, payload) values ($1, $2, $3, 1, $4)`,
		topic, key, eventType, b)
	return err
}

type ArtifactInfo struct {
	MeshSHA map[string]string // brep sha -> glb sha
}

// PersistExtraction writes geometries, part versions and placement edges for a
// revision and marks it ready. Geometry rows are shared across revisions by B-rep hash.
func PersistExtraction(ctx context.Context, tx pgx.Tx, rev int64, e *extraction.Extraction, info ArtifactInfo) error {
	a, err := graph.New(e)
	if err != nil {
		return err
	}
	hashes := a.ContentHashes()
	versionID := map[string]int64{}
	for _, d := range e.Definitions {
		var geomID *int64
		if d.Kind == "part" {
			props, _ := json.Marshal(d.Props)
			var gid int64
			err := tx.QueryRow(ctx, `
				with b as (select id from artifacts where kind = 'brep' and sha256 = $1),
				     m as (select id from artifacts where kind = 'glb' and sha256 = $2)
				insert into geometries (brep_sha256, brep_artifact_id, mesh_artifact_id, volume, area, faces, edges, solids, dims, bbox, props, algo)
				values ($1, (select id from b), (select id from m), $3, $4, $5, $6, $7, $8, $9, $10, $11)
				on conflict (brep_sha256) do update set brep_sha256 = excluded.brep_sha256
				returning id`,
				d.Geometry, info.MeshSHA[d.Geometry], d.Props.Volume, d.Props.Area, d.Props.Faces, d.Props.Edges,
				d.Props.Solids, d.Props.Dims[:], d.Props.BBox[:], props, e.Algo).Scan(&gid)
			if err != nil {
				return fmt.Errorf("geometry %s: %w", d.Geometry, err)
			}
			geomID = &gid
		}
		var color []float32
		for _, c := range d.Color {
			color = append(color, float32(c))
		}
		var src *string
		if d.SourceID != "" {
			src = &d.SourceID
		}
		var vid int64
		if err := tx.QueryRow(ctx, `insert into part_versions (revision_id, def_key, name, source_id, kind, geometry_id, color, content_hash)
			values ($1, $2, $3, $4, $5, $6, $7, $8) returning id`,
			rev, d.Key, d.Name, src, d.Kind, geomID, color, hashes[d.Key]).Scan(&vid); err != nil {
			return fmt.Errorf("definition %s: %w", d.Key, err)
		}
		versionID[d.Key] = vid
	}
	rows := make([][]any, 0, len(e.Instances))
	for _, in := range e.Instances {
		rows = append(rows, []any{rev, versionID[in.Parent], versionID[in.Child], in.Key, in.Name, in.Transform[:]})
	}
	if _, err := tx.CopyFrom(ctx, pgx.Identifier{"component_instances"},
		[]string{"revision_id", "parent_version_id", "child_version_id", "inst_key", "name", "transform"},
		pgx.CopyFromRows(rows)); err != nil {
		return fmt.Errorf("instances: %w", err)
	}
	_, err = tx.Exec(ctx, `update revisions set status = 'ready', root_version_id = $2, declared_units = $3 where id = $1`,
		rev, versionID[e.Roots[0]], e.Source.LengthUnits)
	return err
}

// Loaded is a revision rebuilt from the database, with row ids by extraction key.
type Loaded struct {
	Revision   int64
	AssemblyID int64
	Seq        int
	Graph      *graph.Assembly
	VersionID  map[string]int64 // def key -> part_versions.id
	PartID     map[string]int64 // def key -> parts.id (once assigned)
	InstanceID map[string]int64 // inst key -> component_instances.id
}

func Load(ctx context.Context, q *pgxpool.Pool, rev int64) (*Loaded, error) {
	l := &Loaded{Revision: rev, VersionID: map[string]int64{}, PartID: map[string]int64{}, InstanceID: map[string]int64{}}
	var root *string
	if err := q.QueryRow(ctx, `select r.assembly_id, r.seq, pv.def_key from revisions r
		left join part_versions pv on pv.id = r.root_version_id where r.id = $1 and r.status = 'ready'`, rev).
		Scan(&l.AssemblyID, &l.Seq, &root); err != nil {
		return nil, fmt.Errorf("revision %d: %w", rev, err)
	}
	e := &extraction.Extraction{Format: "compair.extraction/1"}
	if root != nil {
		e.Roots = []string{*root}
	}
	rows, err := q.Query(ctx, `select pv.id, pv.part_id, pv.def_key, pv.name, coalesce(pv.source_id, ''), pv.kind,
		coalesce(g.brep_sha256, ''), g.props, pv.color
		from part_versions pv left join geometries g on g.id = pv.geometry_id where pv.revision_id = $1 order by pv.id`, rev)
	if err != nil {
		return nil, err
	}
	byID := map[int64]string{}
	for rows.Next() {
		var d extraction.Definition
		var id int64
		var part *int64
		var props []byte
		var color []float32
		if err := rows.Scan(&id, &part, &d.Key, &d.Name, &d.SourceID, &d.Kind, &d.Geometry, &props, &color); err != nil {
			return nil, err
		}
		if props != nil {
			d.Props = &extraction.Props{}
			if err := json.Unmarshal(props, d.Props); err != nil {
				return nil, err
			}
		}
		for _, c := range color {
			d.Color = append(d.Color, float64(c))
		}
		e.Definitions = append(e.Definitions, d)
		l.VersionID[d.Key] = id
		byID[id] = d.Key
		if part != nil {
			l.PartID[d.Key] = *part
		}
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	rows, err = q.Query(ctx, `select id, inst_key, parent_version_id, child_version_id, name, transform
		from component_instances where revision_id = $1 order by id`, rev)
	if err != nil {
		return nil, err
	}
	for rows.Next() {
		var in extraction.Instance
		var id, p, c int64
		var t []float64
		if err := rows.Scan(&id, &in.Key, &p, &c, &in.Name, &t); err != nil {
			return nil, err
		}
		in.Parent, in.Child = byID[p], byID[c]
		copy(in.Transform[:], t)
		e.Instances = append(e.Instances, in)
		l.InstanceID[in.Key] = id
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	l.Graph, err = graph.New(e)
	return l, err
}

// SaveComparison stores matches and change records, and gives every head
// definition a stable part identity: matched ones inherit the base part, the rest
// start new parts.
func SaveComparison(ctx context.Context, tx pgx.Tx, b, h *Loaded, m *match.Result, r *diff.Report, algo string) (int64, error) {
	summary, _ := json.Marshal(map[string]any{"counts": r.Counts, "impacted": len(r.Impacted)})
	var cmp int64
	if err := tx.QueryRow(ctx, `insert into comparisons (base_revision_id, head_revision_id, matcher, algo, summary)
		values ($1, $2, $3, $4, $5) returning id`, b.Revision, h.Revision, m.Options.Name, algo, summary).Scan(&cmp); err != nil {
		return 0, err
	}
	for _, d := range m.Defs {
		ev, _ := json.Marshal(d.Evidence)
		cands, _ := json.Marshal(d.Candidates)
		if _, err := tx.Exec(ctx, `insert into matches (comparison_id, level, base_ref, head_ref, stage, method, score, status, evidence, candidates)
			values ($1, 'definition', $2, $3, $4, $5, $6, $7, $8, $9)`,
			cmp, ref(b.VersionID, d.Base), ref(h.VersionID, d.Head), d.Stage, d.Method, d.Score, d.Status, ev, cands); err != nil {
			return 0, fmt.Errorf("definition match: %w", err)
		}
	}
	for _, e := range m.Edges {
		ev, _ := json.Marshal(e.Evidence)
		if _, err := tx.Exec(ctx, `insert into matches (comparison_id, level, base_ref, head_ref, stage, method, score, status, evidence)
			values ($1, 'instance', $2, $3, 0, $4, 0, $5, $6)`,
			cmp, ref(b.InstanceID, e.Base), ref(h.InstanceID, e.Head), e.Method, e.Status, ev); err != nil {
			return 0, fmt.Errorf("instance match: %w", err)
		}
	}
	// Part identities for the head revision.
	for _, k := range h.Graph.DefKeys() {
		if _, ok := h.PartID[k]; ok {
			continue
		}
		var part int64
		inherited := false
		for bk, hk := range m.DefMap {
			if hk == k {
				if p, ok := b.PartID[bk]; ok {
					part, inherited = p, true
				}
				break
			}
		}
		if !inherited {
			if err := tx.QueryRow(ctx, `insert into parts (assembly_id, kind, first_revision_id) values ($1, $2, $3) returning id`,
				h.AssemblyID, h.Graph.Defs[k].Kind, h.Revision).Scan(&part); err != nil {
				return 0, err
			}
		}
		if _, err := tx.Exec(ctx, `update part_versions set part_id = $2 where id = $1`, h.VersionID[k], part); err != nil {
			return 0, err
		}
		h.PartID[k] = part
	}
	for _, c := range r.Changes {
		var baseRef, headRef any
		var part any
		if c.Level == "definition" {
			baseRef, headRef = ref(b.VersionID, c.Base), ref(h.VersionID, c.Head)
			if p, ok := h.PartID[c.Head]; ok {
				part = p
			} else if p, ok := b.PartID[c.Base]; ok {
				part = p
			}
		} else {
			baseRef, headRef = ref(b.InstanceID, c.Base), ref(h.InstanceID, c.Head)
			if c.Head != "" {
				part = h.PartID[h.Graph.Edges[c.Head].Child]
			} else if p, ok := b.PartID[b.Graph.Edges[c.Base].Child]; ok {
				part = p
			}
		}
		before, _ := json.Marshal(c.Before)
		after, _ := json.Marshal(c.After)
		ev, _ := json.Marshal(c.Evidence)
		status := "complete"
		if c.Category == diff.GeometryUnknown || c.Category == diff.UnresolvedIdentity {
			status = "needs_review"
		}
		if _, err := tx.Exec(ctx, `insert into change_records (comparison_id, category, level, base_ref, head_ref, part_id, name, field, before, after, evidence, analysis_status)
			values ($1, $2, $3, $4, $5, $6, $7, nullif($8, ''), $9, $10, $11, $12)`,
			cmp, c.Category, c.Level, baseRef, headRef, part, c.Name, c.Field, before, after, ev, status); err != nil {
			return 0, fmt.Errorf("change record: %w", err)
		}
	}
	return cmp, nil
}

// AssignInitialParts gives every definition of a first revision a new part identity.
func AssignInitialParts(ctx context.Context, tx pgx.Tx, rev int64) error {
	_, err := tx.Exec(ctx, `
		with v as (select pv.id, pv.kind, r.assembly_id from part_versions pv join revisions r on r.id = pv.revision_id
		           where pv.revision_id = $1 and pv.part_id is null),
		     p as (insert into parts (assembly_id, kind, first_revision_id)
		           select assembly_id, kind, $1 from v order by id returning id),
		     pairs as (select v.id as vid, p.id as pid from
		           (select id, row_number() over (order by id) n from v) v
		           join (select id, row_number() over (order by id) n from p) p using (n))
		update part_versions set part_id = pairs.pid from pairs where part_versions.id = pairs.vid`, rev)
	return err
}

func ref(m map[string]int64, k string) any {
	if k == "" {
		return nil
	}
	if v, ok := m[k]; ok {
		return v
	}
	return nil
}
