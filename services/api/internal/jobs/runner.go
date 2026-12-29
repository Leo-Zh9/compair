// Package jobs runs the Go side of the analysis pipeline. Jobs live in PostgreSQL
// (analysis_jobs) and use the same claim, lease and token protocol as the Python
// workers.
package jobs

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"os"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"github.com/Leo-Zh9/compair/services/api/internal/blob"
	"github.com/Leo-Zh9/compair/services/api/internal/metrics"
	"github.com/Leo-Zh9/compair/services/api/internal/store"
)

type Job struct {
	ID           int64
	Kind         string
	RevisionID   *int64
	ComparisonID *int64
	Payload      json.RawMessage
	Attempts     int
	Token        uuid.UUID
}

// ErrPermanent marks a failure retrying cannot fix.
var ErrPermanent = errors.New("permanent")

type Runner struct {
	S      *store.Store
	Blobs  blob.Store
	Worker string
	Lease  time.Duration
	Log    *slog.Logger
}

var Kinds = []string{"persist", "compare", "analyze"}

func (r *Runner) Run(ctx context.Context) {
	if r.Worker == "" {
		h, _ := os.Hostname()
		r.Worker = fmt.Sprintf("go-%s-%d", h, os.Getpid())
	}
	reap := time.NewTicker(10 * time.Second)
	defer reap.Stop()
	for ctx.Err() == nil {
		select {
		case <-reap.C:
			var n int
			if err := r.S.Pool.QueryRow(ctx, `select compair_reap_expired()`).Scan(&n); err == nil && n > 0 {
				r.Log.Warn("requeued jobs with expired leases", "jobs", n)
				metrics.LeasesExpired.Add(float64(n))
			}
		default:
		}
		j, err := r.claim(ctx)
		if err != nil {
			r.Log.Error("claim", "err", err)
			sleep(ctx, time.Second)
			continue
		}
		if j == nil {
			sleep(ctx, 500*time.Millisecond)
			continue
		}
		r.execute(ctx, j)
	}
}

func sleep(ctx context.Context, d time.Duration) {
	select {
	case <-ctx.Done():
	case <-time.After(d):
	}
}

func (r *Runner) claim(ctx context.Context) (*Job, error) {
	j := &Job{}
	err := r.S.Pool.QueryRow(ctx, `select id, kind, revision_id, comparison_id, payload, attempts, owner_token
		from compair_claim_job($1, $2, $3)`, Kinds, r.Worker, int(r.Lease.Seconds())).
		Scan(&j.ID, &j.Kind, &j.RevisionID, &j.ComparisonID, &j.Payload, &j.Attempts, &j.Token)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	return j, err
}

func (r *Runner) execute(ctx context.Context, j *Job) {
	log := r.Log.With("job_id", j.ID, "kind", j.Kind, "revision_id", deref(j.RevisionID), "attempt", j.Attempts)
	hbCtx, stop := context.WithCancel(ctx)
	defer stop()
	go func() {
		t := time.NewTicker(r.Lease / 3)
		defer t.Stop()
		for {
			select {
			case <-hbCtx.Done():
				return
			case <-t.C:
				var ok bool
				if err := r.S.Pool.QueryRow(hbCtx, `select compair_heartbeat($1, $2, $3)`, j.ID, j.Token, int(r.Lease.Seconds())).Scan(&ok); err == nil && !ok {
					log.Warn("lease lost")
					return
				}
			}
		}
	}()
	t0 := time.Now()
	var err error
	switch j.Kind {
	case "persist":
		err = r.persist(ctx, j)
	case "compare":
		err = r.compare(ctx, j)
	case "analyze":
		err = r.analyze(ctx, j)
	default:
		err = fmt.Errorf("%w: unknown kind %s", ErrPermanent, j.Kind)
	}
	metrics.JobSeconds.WithLabelValues(j.Kind).Observe(time.Since(t0).Seconds())
	if err == nil {
		metrics.Jobs.WithLabelValues(j.Kind, "succeeded").Inc()
		log.Info("job succeeded", "ms", time.Since(t0).Milliseconds())
		return
	}
	if errors.Is(err, errLost) {
		metrics.Jobs.WithLabelValues(j.Kind, "lost").Inc()
		log.Warn("lease lost; results discarded")
		return
	}
	retry := !errors.Is(err, ErrPermanent)
	var state string
	msg, _ := json.Marshal(map[string]string{"code": "go_" + j.Kind, "message": err.Error()})
	if e := r.S.Pool.QueryRow(ctx, `select compair_fail_job($1, $2, $3, $4)`, j.ID, j.Token, msg, retry).Scan(&state); e != nil {
		log.Error("fail job", "err", e)
	}
	metrics.Jobs.WithLabelValues(j.Kind, state).Inc()
	log.Error("job failed", "err", err, "state", state)
}

var errLost = errors.New("lease lost")

// finish completes the job inside tx; when the token no longer owns the job the
// whole transaction, and every write in it, rolls back.
func finish(ctx context.Context, tx pgx.Tx, j *Job, result any) error {
	b, _ := json.Marshal(result)
	var ok bool
	if err := tx.QueryRow(ctx, `select compair_complete_job($1, $2, $3)`, j.ID, j.Token, b).Scan(&ok); err != nil {
		return err
	}
	if !ok {
		return errLost
	}
	return nil
}

func deref(p *int64) int64 {
	if p == nil {
		return 0
	}
	return *p
}
