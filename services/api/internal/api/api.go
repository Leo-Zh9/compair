// Package api serves the Go service's HTTP endpoints: progress streams, report
// exports, health and metrics. Project, revision and review CRUD lives in the
// Next.js application.
package api

import (
	"context"
	"encoding/csv"
	"encoding/json"
	"fmt"
	"log/slog"
	"net/http"
	"strconv"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/prometheus/client_golang/prometheus/promhttp"

	"github.com/Leo-Zh9/compair/services/api/internal/events"
	"github.com/Leo-Zh9/compair/services/api/internal/metrics"
)

type Server struct {
	Pool   *pgxpool.Pool
	Broker *events.Broker
	Log    *slog.Logger
}

func (s *Server) Handler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /healthz", func(w http.ResponseWriter, _ *http.Request) { w.Write([]byte("ok")) })
	mux.HandleFunc("GET /readyz", s.ready)
	mux.Handle("GET /metrics", promhttp.Handler())
	mux.HandleFunc("GET /api/revisions/{id}/stream", s.stream)
	mux.HandleFunc("GET /api/revisions/{id}/state", s.state)
	mux.HandleFunc("GET /api/comparisons/{id}/report", s.report)
	return s.instrument(mux)
}

func (s *Server) instrument(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		t0 := time.Now()
		rw := &status{ResponseWriter: w, code: 200}
		next.ServeHTTP(rw, r)
		_, pattern := http.DefaultServeMux.Handler(r)
		if r.Pattern != "" {
			pattern = r.Pattern
		}
		metrics.HTTPSeconds.WithLabelValues(pattern, strconv.Itoa(rw.code)).Observe(time.Since(t0).Seconds())
	})
}

type status struct {
	http.ResponseWriter
	code int
}

func (s *status) WriteHeader(c int) { s.code = c; s.ResponseWriter.WriteHeader(c) }
func (s *status) Flush() {
	if f, ok := s.ResponseWriter.(http.Flusher); ok {
		f.Flush()
	}
}

func (s *Server) ready(w http.ResponseWriter, r *http.Request) {
	ctx, cancel := context.WithTimeout(r.Context(), 2*time.Second)
	defer cancel()
	if err := s.Pool.Ping(ctx); err != nil {
		http.Error(w, "database unavailable", http.StatusServiceUnavailable)
		return
	}
	w.Write([]byte("ready"))
}

func idParam(r *http.Request) (int64, error) { return strconv.ParseInt(r.PathValue("id"), 10, 64) }

// Snapshot is the full progress state of a revision, read from PostgreSQL. A
// reconnecting client gets this first, so nothing missed while disconnected matters.
type Snapshot struct {
	RevisionID int64            `json:"revision_id"`
	Status     string           `json:"status"`
	Error      json.RawMessage  `json:"error,omitempty"`
	Jobs       []JobState       `json:"jobs"`
	Analysis   json.RawMessage  `json:"analysis,omitempty"`
	Comparison *int64           `json:"comparison_id,omitempty"`
	Findings   map[string]int   `json:"findings"`
}

type JobState struct {
	ID       int64           `json:"id"`
	Kind     string          `json:"kind"`
	State    string          `json:"state"`
	Attempts int             `json:"attempts"`
	Error    json.RawMessage `json:"error,omitempty"`
}

func (s *Server) snapshot(ctx context.Context, rev int64) (*Snapshot, error) {
	t0 := time.Now()
	defer func() { metrics.QuerySeconds.WithLabelValues("snapshot").Observe(time.Since(t0).Seconds()) }()
	sn := &Snapshot{RevisionID: rev, Findings: map[string]int{}}
	if err := s.Pool.QueryRow(ctx, `select status, import_error from revisions where id = $1`, rev).Scan(&sn.Status, &sn.Error); err != nil {
		return nil, err
	}
	rows, err := s.Pool.Query(ctx, `select id, kind, state::text, attempts, error from analysis_jobs where revision_id = $1 order by id`, rev)
	if err != nil {
		return nil, err
	}
	sn.Jobs, err = pgx.CollectRows(rows, func(r pgx.CollectableRow) (JobState, error) {
		var j JobState
		return j, r.Scan(&j.ID, &j.Kind, &j.State, &j.Attempts, &j.Error)
	})
	if err != nil {
		return nil, err
	}
	s.Pool.QueryRow(ctx, `select stats from revision_analyses where revision_id = $1 order by id desc limit 1`, rev).Scan(&sn.Analysis)
	s.Pool.QueryRow(ctx, `select id from comparisons where head_revision_id = $1 order by id desc limit 1`, rev).Scan(&sn.Comparison)
	frows, err := s.Pool.Query(ctx, `select f.state, count(*) from interference_findings f
		where f.analysis_id = (select max(id) from revision_analyses where revision_id = $1) group by f.state`, rev)
	if err == nil {
		for frows.Next() {
			var k string
			var n int
			frows.Scan(&k, &n)
			sn.Findings[k] = n
		}
		frows.Close()
	}
	return sn, nil
}

func (s *Server) state(w http.ResponseWriter, r *http.Request) {
	rev, err := idParam(r)
	if err != nil {
		http.Error(w, "bad id", 400)
		return
	}
	sn, err := s.snapshot(r.Context(), rev)
	if err != nil {
		http.Error(w, "not found", 404)
		return
	}
	writeJSON(w, sn)
}

// stream: Server-Sent Events. First a snapshot, then every event for the revision.
// After each event the snapshot is sent again, so the client never has to apply
// deltas in order.
func (s *Server) stream(w http.ResponseWriter, r *http.Request) {
	rev, err := idParam(r)
	if err != nil {
		http.Error(w, "bad id", 400)
		return
	}
	f, ok := w.(http.Flusher)
	if !ok {
		http.Error(w, "streaming unsupported", 500)
		return
	}
	ch, cancel := s.Broker.Subscribe(strconv.FormatInt(rev, 10))
	defer cancel()
	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("Cache-Control", "no-cache")
	w.Header().Set("X-Accel-Buffering", "no")
	send := func(event, id string, v any) error {
		b, _ := json.Marshal(v)
		if id != "" {
			fmt.Fprintf(w, "id: %s\n", id)
		}
		_, err := fmt.Fprintf(w, "event: %s\ndata: %s\n\n", event, b)
		f.Flush()
		return err
	}
	sn, err := s.snapshot(r.Context(), rev)
	if err != nil {
		http.Error(w, "not found", 404)
		return
	}
	if send("snapshot", "", sn) != nil {
		return
	}
	keep := time.NewTicker(15 * time.Second)
	defer keep.Stop()
	for {
		select {
		case <-r.Context().Done():
			return
		case <-keep.C:
			fmt.Fprint(w, ": keep-alive\n\n")
			f.Flush()
		case e := <-ch:
			if send(e.Type, e.ID, e) != nil {
				return
			}
			if sn, err := s.snapshot(r.Context(), rev); err == nil {
				send("snapshot", "", sn)
			}
		}
	}
}

func writeJSON(w http.ResponseWriter, v any) {
	w.Header().Set("Content-Type", "application/json")
	enc := json.NewEncoder(w)
	enc.SetIndent("", " ")
	enc.Encode(v)
}

type reportRow struct {
	ID         int64           `json:"id"`
	Category   string          `json:"category"`
	Level      string          `json:"level"`
	Name       string          `json:"name"`
	Field      *string         `json:"field,omitempty"`
	Before     json.RawMessage `json:"before,omitempty"`
	After      json.RawMessage `json:"after,omitempty"`
	Evidence   json.RawMessage `json:"evidence,omitempty"`
	Decision   string          `json:"decision"`
	Stale      bool            `json:"stale"`
	Reviewer   *string         `json:"reviewer,omitempty"`
}

type bomRow struct {
	Name    string `json:"name"`
	Kind    string `json:"kind"`
	BaseQty int64  `json:"base_qty"`
	HeadQty int64  `json:"head_qty"`
}

// report exports one comparison as JSON (everything) or CSV (change table).
func (s *Server) report(w http.ResponseWriter, r *http.Request) {
	cmp, err := idParam(r)
	if err != nil {
		http.Error(w, "bad id", 400)
		return
	}
	ctx := r.Context()
	var base, head int64
	var summary json.RawMessage
	if err := s.Pool.QueryRow(ctx, `select base_revision_id, head_revision_id, summary from comparisons where id = $1`, cmp).Scan(&base, &head, &summary); err != nil {
		http.Error(w, "not found", 404)
		return
	}
	rows, err := s.Pool.Query(ctx, `select cr.id, cr.category::text, cr.level, cr.name, cr.field, cr.before, cr.after, cr.evidence,
		v.decision::text, v.stale, v.reviewer
		from change_records cr join v_review_status v on v.change_record_id = cr.id
		where cr.comparison_id = $1 order by cr.category, cr.name`, cmp)
	if err != nil {
		http.Error(w, err.Error(), 500)
		return
	}
	changes, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (reportRow, error) {
		var x reportRow
		return x, row.Scan(&x.ID, &x.Category, &x.Level, &x.Name, &x.Field, &x.Before, &x.After, &x.Evidence, &x.Decision, &x.Stale, &x.Reviewer)
	})
	if err != nil {
		http.Error(w, err.Error(), 500)
		return
	}
	if r.URL.Query().Get("format") == "csv" {
		w.Header().Set("Content-Type", "text/csv")
		w.Header().Set("Content-Disposition", fmt.Sprintf("attachment; filename=comparison-%d.csv", cmp))
		cw := csv.NewWriter(w)
		cw.Write([]string{"change_id", "category", "level", "component", "field", "before", "after", "decision", "stale"})
		for _, c := range changes {
			field := ""
			if c.Field != nil {
				field = *c.Field
			}
			cw.Write([]string{strconv.FormatInt(c.ID, 10), c.Category, c.Level, c.Name, field, string(c.Before), string(c.After), c.Decision, strconv.FormatBool(c.Stale)})
		}
		cw.Flush()
		return
	}
	brows, err := s.Pool.Query(ctx, `select coalesce(h.name, b.name), coalesce(h.kind, b.kind), coalesce(b.quantity, 0), coalesce(h.quantity, 0)
		from compair_bom($1) b full join compair_bom($2) h on h.part_id = b.part_id
		where coalesce(b.quantity, 0) <> coalesce(h.quantity, 0) order by 1`, base, head)
	if err != nil {
		http.Error(w, err.Error(), 500)
		return
	}
	bom, _ := pgx.CollectRows(brows, func(row pgx.CollectableRow) (bomRow, error) {
		var x bomRow
		return x, row.Scan(&x.Name, &x.Kind, &x.BaseQty, &x.HeadQty)
	})
	type impact struct {
		Name       string   `json:"name"`
		Changes    int64    `json:"changes"`
		Categories []string `json:"categories"`
	}
	irows, err := s.Pool.Query(ctx, `select name, changes, categories from compair_impacted($1) order by name`, cmp)
	if err != nil {
		http.Error(w, err.Error(), 500)
		return
	}
	imp, _ := pgx.CollectRows(irows, func(row pgx.CollectableRow) (impact, error) {
		var x impact
		return x, row.Scan(&x.Name, &x.Changes, &x.Categories)
	})
	w.Header().Set("Content-Disposition", fmt.Sprintf("attachment; filename=comparison-%d.json", cmp))
	writeJSON(w, map[string]any{"format": "compair.report/1", "comparison_id": cmp, "base_revision_id": base,
		"head_revision_id": head, "summary": summary, "changes": changes, "bom_changes": bom, "impacted_assemblies": imp})
}
