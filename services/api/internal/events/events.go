// Package events moves outbox rows to Kafka and consumes them again.
//
// Delivery is at least once. The relay marks a row published only after Kafka
// acknowledged it, so a crash in between publishes the row twice. Consumers
// make that safe: each one records the event id in processed_events in the same
// transaction as its own update, and skips ids it has seen.
package events

import (
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"strconv"
	"sync"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/twmb/franz-go/pkg/kadm"
	"github.com/twmb/franz-go/pkg/kgo"

	"github.com/Leo-Zh9/compair/services/api/internal/metrics"
)

type Event struct {
	ID            string          `json:"id"`
	Topic         string          `json:"topic"`
	Key           string          `json:"key"`
	Type          string          `json:"type"`
	SchemaVersion int             `json:"schema_version"`
	Payload       json.RawMessage `json:"payload"`
	CreatedAt     time.Time       `json:"created_at"`
}

// Publisher sends a batch; it returns only when every record is acknowledged.
type Publisher interface {
	Publish(ctx context.Context, evs []Event) error
}

// Relay polls the outbox. Rows are locked with SKIP LOCKED, so several relays can
// run without publishing the same row concurrently.
type Relay struct {
	Pool *pgxpool.Pool
	Pub  Publisher
	Log  *slog.Logger
}

func (r *Relay) Run(ctx context.Context) {
	for ctx.Err() == nil {
		n, err := r.once(ctx)
		if err != nil {
			r.Log.Error("outbox relay", "err", err)
		}
		var lag float64
		var pending int
		r.Pool.QueryRow(ctx, `select coalesce(extract(epoch from now() - min(created_at)), 0), count(*) from outbox where published_at is null`).Scan(&lag, &pending)
		metrics.OutboxLag.Set(lag)
		metrics.OutboxPending.Set(float64(pending))
		if n == 0 || err != nil {
			select {
			case <-ctx.Done():
			case <-time.After(250 * time.Millisecond):
			}
		}
	}
}

func (r *Relay) once(ctx context.Context) (int, error) {
	var n int
	err := pgx.BeginFunc(ctx, r.Pool, func(tx pgx.Tx) error {
		rows, err := tx.Query(ctx, `select id, topic, key, event_type, schema_version, payload, created_at from outbox
			where published_at is null order by created_at, id limit 200 for update skip locked`)
		if err != nil {
			return err
		}
		evs, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (Event, error) {
			var e Event
			err := row.Scan(&e.ID, &e.Topic, &e.Key, &e.Type, &e.SchemaVersion, &e.Payload, &e.CreatedAt)
			return e, err
		})
		if err != nil || len(evs) == 0 {
			return err
		}
		if err := r.Pub.Publish(ctx, evs); err != nil {
			ids := make([]string, len(evs))
			for i, e := range evs {
				ids[i] = e.ID
			}
			tx.Exec(ctx, `update outbox set attempts = attempts + 1, last_error = $2 where id = any($1::uuid[])`, ids, err.Error())
			return nil
		}
		ids := make([]string, len(evs))
		for i, e := range evs {
			ids[i] = e.ID
		}
		if _, err := tx.Exec(ctx, `update outbox set published_at = now(), attempts = attempts + 1 where id = any($1::uuid[])`, ids); err != nil {
			return err
		}
		n = len(evs)
		metrics.OutboxPublished.Add(float64(n))
		return nil
	})
	return n, err
}

// KafkaPublisher writes one record per event. The key is the revision id, so all
// events of one revision land on one partition in order.
type KafkaPublisher struct{ C *kgo.Client }

func (k KafkaPublisher) Publish(ctx context.Context, evs []Event) error {
	recs := make([]*kgo.Record, len(evs))
	for i, e := range evs {
		b, _ := json.Marshal(e)
		recs[i] = &kgo.Record{Topic: e.Topic, Key: []byte(e.Key), Value: b, Headers: []kgo.RecordHeader{
			{Key: "event_id", Value: []byte(e.ID)}, {Key: "event_type", Value: []byte(e.Type)},
			{Key: "schema_version", Value: []byte(strconv.Itoa(e.SchemaVersion))}}}
	}
	return k.C.ProduceSync(ctx, recs...).FirstErr()
}

// LocalPublisher hands events straight to the in-process broker, for running
// without Kafka. The same consumers run on it.
type LocalPublisher struct{ Handlers []func(context.Context, Event) error }

func (l LocalPublisher) Publish(ctx context.Context, evs []Event) error {
	for _, e := range evs {
		for _, h := range l.Handlers {
			if err := h(ctx, e); err != nil {
				return err
			}
		}
	}
	return nil
}

// Broker fans events out to SSE subscribers by revision.
type Broker struct {
	mu   sync.Mutex
	subs map[string]map[chan Event]bool
}

func NewBroker() *Broker { return &Broker{subs: map[string]map[chan Event]bool{}} }

func (b *Broker) Subscribe(key string) (chan Event, func()) {
	ch := make(chan Event, 64)
	b.mu.Lock()
	if b.subs[key] == nil {
		b.subs[key] = map[chan Event]bool{}
	}
	b.subs[key][ch] = true
	b.mu.Unlock()
	return ch, func() {
		b.mu.Lock()
		delete(b.subs[key], ch)
		b.mu.Unlock()
	}
}

func (b *Broker) Handle(_ context.Context, e Event) error {
	b.mu.Lock()
	defer b.mu.Unlock()
	for ch := range b.subs[e.Key] {
		select {
		case ch <- e:
		default: // slow client: it will resync from the snapshot on reconnect
		}
	}
	return nil
}

// Activity is a durable consumer: it records each event once in revision_activity.
type Activity struct{ Pool *pgxpool.Pool }

const ActivityConsumer = "revision-activity"

func (a Activity) Handle(ctx context.Context, e Event) error {
	var p struct {
		RevisionID int64 `json:"revision_id"`
	}
	if err := json.Unmarshal(e.Payload, &p); err != nil || p.RevisionID == 0 {
		metrics.ConsumerProcessed.WithLabelValues(ActivityConsumer, "skipped").Inc()
		return nil
	}
	err := pgx.BeginFunc(ctx, a.Pool, func(tx pgx.Tx) error {
		tag, err := tx.Exec(ctx, `insert into processed_events (consumer, event_id) values ($1, $2) on conflict do nothing`, ActivityConsumer, e.ID)
		if err != nil {
			return err
		}
		if tag.RowsAffected() == 0 {
			return errDuplicate
		}
		_, err = tx.Exec(ctx, `insert into revision_activity (event_id, revision_id, event_type, payload, occurred_at) values ($1, $2, $3, $4, $5)`,
			e.ID, p.RevisionID, e.Type, e.Payload, e.CreatedAt)
		return err
	})
	switch {
	case errors.Is(err, errDuplicate):
		metrics.ConsumerProcessed.WithLabelValues(ActivityConsumer, "duplicate").Inc()
		return nil
	case err != nil:
		metrics.ConsumerProcessed.WithLabelValues(ActivityConsumer, "error").Inc()
		return err
	}
	metrics.ConsumerProcessed.WithLabelValues(ActivityConsumer, "applied").Inc()
	return nil
}

var errDuplicate = errors.New("duplicate event")

// Consume runs a consumer group. Offsets are committed only after the handler
// succeeded, and a failed handler is retried with backoff, never skipped.
func Consume(ctx context.Context, brokers []string, group, topic string, h func(context.Context, Event) error, log *slog.Logger) error {
	c, err := kgo.NewClient(kgo.SeedBrokers(brokers...), kgo.ConsumerGroup(group), kgo.ConsumeTopics(topic),
		kgo.DisableAutoCommit(), kgo.ConsumeResetOffset(kgo.NewOffset().AtStart()))
	if err != nil {
		return err
	}
	defer c.Close()
	adm := kadm.NewClient(c)
	go func() {
		t := time.NewTicker(5 * time.Second)
		defer t.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-t.C:
				lags, err := adm.Lag(ctx, group)
				if err != nil {
					continue
				}
				for _, l := range lags {
					for _, tp := range l.Lag {
						for p, pl := range tp {
							metrics.ConsumerLag.WithLabelValues(group, strconv.Itoa(int(p))).Set(float64(pl.Lag))
						}
					}
				}
			}
		}
	}()
	for ctx.Err() == nil {
		fs := c.PollFetches(ctx)
		if fs.IsClientClosed() {
			return nil
		}
		fs.EachError(func(t string, p int32, err error) { log.Error("fetch", "topic", t, "partition", p, "err", err) })
		var failed bool
		fs.EachRecord(func(rec *kgo.Record) {
			if failed {
				return
			}
			var e Event
			if err := json.Unmarshal(rec.Value, &e); err != nil {
				log.Error("undecodable event; skipped", "offset", rec.Offset, "err", err)
				return
			}
			for attempt := 0; ; attempt++ {
				if err := h(ctx, e); err == nil {
					break
				} else if attempt >= 5 || ctx.Err() != nil {
					log.Error("consumer handler failed; will re-read from last commit", "event", e.ID, "err", err)
					failed = true
					return
				}
				time.Sleep(time.Duration(1<<attempt) * 100 * time.Millisecond)
			}
		})
		if failed {
			// Rewind to the committed offsets so nothing after the failure is lost.
			c.SetOffsets(c.CommittedOffsets())
			continue
		}
		if err := c.CommitUncommittedOffsets(ctx); err != nil {
			log.Error("commit", "err", err)
		}
	}
	return nil
}
