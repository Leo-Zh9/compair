// bench-db runs Benchmark D (docs/evaluation.md) against a migrated database.
package main

import (
	"context"
	"encoding/json"
	"flag"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"sort"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

type size struct {
	Name                                  string
	Levels, Pool, Fanout, Repeat, Leaves int
}

var sizes = []size{
	{"small", 3, 4, 2, 2, 3},
	{"medium", 4, 8, 3, 2, 5},
	{"large", 5, 12, 3, 3, 6},
}

type measure struct {
	Size       string   `json:"size"`
	Query      string   `json:"query"`
	Variant    string   `json:"variant"`
	Ms         []float64 `json:"execution_ms"`
	MedianMs   float64  `json:"median_ms"`
	RowsOut    int64    `json:"rows_out"`
	RowsNodes  int64    `json:"rows_examined"`
	SharedHit  int64    `json:"shared_hit"`
	SharedRead int64    `json:"shared_read"`
	Indexes    []string `json:"indexes"`
	MemoryKB   int64    `json:"sort_hash_kb"`
	Timeout    bool     `json:"timeout"`
	PlanFile   string   `json:"plan_file"`
}

func main() {
	out := flag.String("out", "results/benchmark-d", "results directory")
	flag.Parse()
	ctx := context.Background()
	pool, err := pgxpool.New(ctx, os.Getenv("DATABASE_URL"))
	check(err)
	stamp := time.Now().UTC().Format("20060102T150405Z")
	planDir := filepath.Join(*out, "plans-"+stamp)
	os.MkdirAll(planDir, 0o755)
	_, err = pool.Exec(ctx, `truncate projects, artifacts restart identity cascade`)
	check(err)

	var ms []measure
	graphs := map[string]map[string]int64{}
	for _, s := range sizes {
		revA, revB, leaf, cmp, stats := build(ctx, pool, s)
		graphs[s.Name] = stats
		fmt.Fprintf(os.Stderr, "%s: %v\n", s.Name, stats)
		pool.Exec(ctx, `analyze`)
		qs := []struct{ q, variant, sql string }{
			{"traversal", "recursive", fmt.Sprintf(`select count(*) from compair_occurrences(%d)`, revA)},
			{"where_used", "recursive", fmt.Sprintf(`select * from compair_where_used(%d, %d)`, revA, leaf)},
			{"bom", "path_expansion", fmt.Sprintf(`select version_id, quantity from compair_bom(%d)`, revA)},
			{"bom", "dag_rollup", fmt.Sprintf(`select version_id, quantity from compair_bom_dag(%d)`, revA)},
			{"revision_comparison", "path_expansion", fmt.Sprintf(`select coalesce(h.part_id, b.part_id), b.quantity, h.quantity from compair_bom(%d) b full join compair_bom(%d) h on h.part_id = b.part_id where b.quantity is distinct from h.quantity`, revA, revB)},
			{"revision_comparison", "dag_rollup", fmt.Sprintf(`select coalesce(h.part_id, b.part_id), b.quantity, h.quantity from compair_bom_dag(%d) b full join compair_bom_dag(%d) h on h.part_id = b.part_id where b.quantity is distinct from h.quantity`, revA, revB)},
			{"review_filter", "view", fmt.Sprintf(`select * from v_review_status where comparison_id = %d and decision = 'pending'`, cmp)},
		}
		// Equivalence before speed.
		for _, pair := range [][2]int{{2, 3}, {4, 5}} {
			if !same(ctx, pool, qs[pair[0]].sql, qs[pair[1]].sql) {
				fmt.Fprintf(os.Stderr, "%s %s: implementations disagree; speed not compared\n", s.Name, qs[pair[0]].q)
				qs[pair[1]].variant += "_DISAGREES"
			}
		}
		for _, idx := range []bool{false, true} {
			if idx {
				_, err := pool.Exec(ctx, `create index if not exists bench_ci_rev_child on component_instances (revision_id, child_version_id)`)
				check(err)
				pool.Exec(ctx, `analyze component_instances`)
			}
			for _, q := range qs {
				if idx && q.q != "where_used" && q.q != "traversal" {
					continue
				}
				v := q.variant
				if idx {
					v += "+rev_child_index"
				}
				m := explain(ctx, pool, q.sql, planDir, s.Name, q.q, v)
				ms = append(ms, m)
				fmt.Fprintf(os.Stderr, "%s %s %s %.2f ms rows=%d timeout=%v\n", s.Name, q.q, v, m.MedianMs, m.RowsOut, m.Timeout)
			}
			if idx {
				pool.Exec(ctx, `drop index bench_ci_rev_child`)
			}
		}
	}
	var ver string
	pool.QueryRow(ctx, `select version()`).Scan(&ver)
	raw := map[string]any{"environment": map[string]any{"postgres": ver, "go": runtime.Version(), "goos": runtime.GOOS,
		"goarch": runtime.GOARCH, "cpus": runtime.NumCPU(), "timestamp": stamp}, "graphs": graphs, "measures": ms}
	b, _ := json.MarshalIndent(raw, "", " ")
	check(os.WriteFile(filepath.Join(*out, "raw-"+stamp+".json"), b, 0o644))
	var sb strings.Builder
	fmt.Fprintln(&sb, "| Size | Query | Variant | Median ms | Rows out | Rows examined | Buffers hit/read | Indexes | Sort/hash KB |")
	fmt.Fprintln(&sb, "|---|---|---|---:|---:|---:|---|---|---:|")
	for _, m := range ms {
		t := fmt.Sprintf("%.2f", m.MedianMs)
		if m.Timeout {
			t = "timeout"
		}
		fmt.Fprintf(&sb, "| %s | %s | %s | %s | %d | %d | %d/%d | %s | %d |\n", m.Size, m.Query, m.Variant, t, m.RowsOut, m.RowsNodes,
			m.SharedHit, m.SharedRead, strings.Join(m.Indexes, ", "), m.MemoryKB)
	}
	check(os.WriteFile(filepath.Join(*out, "summary-"+stamp+".md"), []byte(sb.String()), 0o644))
	fmt.Print(sb.String())
}

func same(ctx context.Context, pool *pgxpool.Pool, a, b string) bool {
	var n int
	err := pool.QueryRow(ctx, fmt.Sprintf(`select count(*) from ((%s except all %s) union all (%s except all %s)) x`, a, b, b, a)).Scan(&n)
	check(err)
	return n == 0
}

// build writes two revisions of one synthetic graph. Revision B changes one leaf's
// quantity so the comparison query has something to find.
func build(ctx context.Context, pool *pgxpool.Pool, s size) (revA, revB, leaf, cmp int64, stats map[string]int64) {
	stats = map[string]int64{}
	err := pgx.BeginFunc(ctx, pool, func(tx pgx.Tx) error {
		var proj, asm, art int64
		must(tx.QueryRow(ctx, `insert into projects (slug, name) values ($1, $1) returning id`, "bench-"+s.Name).Scan(&proj))
		must(tx.QueryRow(ctx, `insert into assemblies (project_id, name) values ($1, 'synthetic') returning id`, proj).Scan(&asm))
		must(tx.QueryRow(ctx, `insert into artifacts (kind, sha256, bytes, storage_key, content_type) values ('step', md5($1) || md5($1), 1, 'x', 'x')
			on conflict (kind, sha256) do update set bytes = 1 returning id`, s.Name).Scan(&art))
		var geom int64
		must(tx.QueryRow(ctx, `insert into artifacts (kind, sha256, bytes, storage_key, content_type) values ('brep', md5($1 || 'g') || md5($1 || 'g'), 1, 'x', 'x') returning id`, s.Name).Scan(&art))
		must(tx.QueryRow(ctx, `insert into geometries (brep_sha256, brep_artifact_id, volume, area, faces, edges, solids, dims, bbox, props, algo)
			values (md5($1 || 'g') || md5($1 || 'g'), $2, 1, 1, 6, 12, 1, '{1,1,1}', '{0,0,0,1,1,1}', '{}', '1') returning id`, s.Name, art).Scan(&geom))
		for r := 1; r <= 2; r++ {
			var rev int64
			if err := tx.QueryRow(ctx, `insert into revisions (assembly_id, seq, label, source_artifact_id, status) values ($1, $2, $3, $4, 'ready') returning id`,
				asm, r, fmt.Sprintf("rev %d", r), art).Scan(&rev); err != nil {
				return err
			}
			ids := map[string]int64{}
			partIDs := map[string]int64{}
			def := func(key, kind string) int64 {
				if id, ok := ids[key]; ok {
					return id
				}
				var pid int64
				if p, ok := partIDs[key]; ok {
					pid = p
				}
				var id int64
				var g any
				if kind == "part" {
					g = geom
				}
				if err := tx.QueryRow(ctx, `insert into part_versions (revision_id, def_key, name, kind, geometry_id, content_hash) values ($1, $2, $2, $3, $4, 'x') returning id`,
					rev, key, kind, g).Scan(&id); err != nil {
					panic(err)
				}
				_ = pid
				ids[key] = id
				return id
			}
			var rows [][]any
			n := 0
			edge := func(p, c int64) {
				n++
				rows = append(rows, []any{rev, p, c, fmt.Sprintf("i%d", n), "", []float64{1, 0, 0, float64(n % 7), 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1}})
			}
			root := def("root", "assembly")
			for l := 0; l < s.Levels; l++ {
				for k := 0; k < s.Pool; k++ {
					a := def(fmt.Sprintf("asm_%d_%d", l, k), "assembly")
					leaves := s.Leaves
					for x := 0; x < leaves; x++ {
						edge(a, def(fmt.Sprintf("leaf_%d_%d", l, (k+x)%(s.Pool*2)), "part"))
					}
					edge(a, def("fastener", "part"))
					if r == 2 && l == s.Levels-1 && k == 0 {
						edge(a, def("fastener", "part")) // the revision difference
					}
					if l+1 < s.Levels {
						for f := 0; f < s.Fanout; f++ {
							child := def(fmt.Sprintf("asm_%d_%d", l+1, (k*s.Fanout+f)%s.Pool), "assembly")
							for rep := 0; rep < s.Repeat; rep++ {
								edge(a, child)
							}
						}
					}
				}
			}
			for f := 0; f < s.Fanout; f++ {
				for rep := 0; rep < s.Repeat; rep++ {
					edge(root, ids[fmt.Sprintf("asm_0_%d", f%s.Pool)])
				}
			}
			if _, err := tx.CopyFrom(ctx, pgx.Identifier{"component_instances"},
				[]string{"revision_id", "parent_version_id", "child_version_id", "inst_key", "name", "transform"}, pgx.CopyFromRows(rows)); err != nil {
				return err
			}
			mustExec(tx.Exec(ctx, `update revisions set root_version_id = $2 where id = $1`, rev, root))
			// Stable identities: same key in both revisions -> same part.
			if r == 1 {
				mustExec(tx.Exec(ctx, `with v as (select id, kind, def_key from part_versions where revision_id = $1),
					p as (insert into parts (assembly_id, kind, first_revision_id) select $2, kind, $1 from v order by id returning id),
					pairs as (select v.id vid, p.id pid from (select id, row_number() over (order by id) n from v) v join (select id, row_number() over (order by id) n from p) p using (n))
					update part_versions set part_id = pairs.pid from pairs where part_versions.id = pairs.vid`, rev, asm))
				revA = rev
				leaf = ids["fastener"]
				stats["definitions"] = int64(len(ids))
				stats["edges"] = int64(len(rows))
			} else {
				mustExec(tx.Exec(ctx, `update part_versions h set part_id = b.part_id from part_versions b where b.revision_id = $1 and h.revision_id = $2 and b.def_key = h.def_key`, revA, rev))
				revB = rev
			}
		}
		var cnt int64
		must(tx.QueryRow(ctx, `select count(*) from compair_bom_dag($1)`, revA).Scan(&cnt))
		var occ int64
		tx.QueryRow(ctx, `select sum(quantity) from compair_bom_dag($1)`, revA).Scan(&occ)
		stats["occurrences"] = occ + 1
		if err := tx.QueryRow(ctx, `insert into comparisons (base_revision_id, head_revision_id, matcher, algo, summary) values ($1, $2, 'bench', '1', '{}') returning id`,
			revA, revB).Scan(&cmp); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `insert into change_records (comparison_id, category, level, name)
			select $1, (array['added','removed','geometry_modified','position_modified','quantity_changed']::change_category[])[1 + g % 5], 'definition', 'c' || g
			from generate_series(1, 2000) g`, cmp); err != nil {
			return err
		}
		_, err := tx.Exec(ctx, `insert into review_decisions (change_record_id, decision, reviewer, head_revision_id)
			select id, (array['accepted','rejected','requires_investigation']::review_decision[])[1 + id % 3], 'bench', $2
			from change_records where comparison_id = $1 and id % 2 = 0`, cmp, revB)
		return err
	})
	check(err)
	return
}

func explain(ctx context.Context, pool *pgxpool.Pool, sql, dir, size, q, variant string) measure {
	m := measure{Size: size, Query: q, Variant: variant}
	var plan []byte
	for i := 0; i < 6; i++ {
		var raw []byte
		err := pgx.BeginFunc(ctx, pool, func(tx pgx.Tx) error {
			if _, err := tx.Exec(ctx, `set local statement_timeout = '120s'`); err != nil {
				return err
			}
			return tx.QueryRow(ctx, "explain (analyze, buffers, format json) "+sql).Scan(&raw)
		})
		if err != nil && strings.Contains(err.Error(), "statement timeout") {
			m.Timeout = true
			return m
		}
		check(err)
		if i == 0 {
			continue // warm-up
		}
		var p []map[string]any
		json.Unmarshal(raw, &p)
		m.Ms = append(m.Ms, p[0]["Execution Time"].(float64))
		plan = raw
	}
	s := append([]float64(nil), m.Ms...)
	sort.Float64s(s)
	m.MedianMs = s[len(s)/2]
	var p []map[string]any
	json.Unmarshal(plan, &p)
	root := p[0]["Plan"].(map[string]any)
	m.RowsOut = int64(root["Actual Rows"].(float64))
	idx := map[string]bool{}
	var walk func(n map[string]any, top bool)
	walk = func(n map[string]any, top bool) {
		loops := 1.0
		if l, ok := n["Actual Loops"].(float64); ok {
			loops = l
		}
		if r, ok := n["Actual Rows"].(float64); ok {
			m.RowsNodes += int64(r * loops)
		}
		if v, ok := n["Shared Hit Blocks"].(float64); ok && top {
			m.SharedHit = int64(v)
		}
		if v, ok := n["Shared Read Blocks"].(float64); ok && top {
			m.SharedRead = int64(v)
		}
		if name, ok := n["Index Name"].(string); ok {
			idx[name] = true
		}
		for _, k := range []string{"Sort Space Used", "Peak Memory Usage"} {
			if v, ok := n[k].(float64); ok && int64(v) > m.MemoryKB {
				m.MemoryKB = int64(v)
			}
		}
		if kids, ok := n["Plans"].([]any); ok {
			for _, k := range kids {
				walk(k.(map[string]any), false)
			}
		}
	}
	walk(root, true)
	for k := range idx {
		m.Indexes = append(m.Indexes, k)
	}
	sort.Strings(m.Indexes)
	m.PlanFile = fmt.Sprintf("%s-%s-%s.json", size, q, variant)
	os.WriteFile(filepath.Join(dir, m.PlanFile), plan, 0o644)
	return m
}

func mustExec(_ any, err error) { must(err) }

func must(err error) {
	if err != nil {
		panic(err)
	}
}

func check(err error) {
	if err != nil {
		fmt.Fprintln(os.Stderr, "bench-db:", err)
		os.Exit(1)
	}
}
