// compair-api runs the Go service: HTTP endpoints, Go jobs, the outbox relay and
// event consumers. COMPAIR_ROLES picks which parts run (default: all).
package main

import (
	"context"
	"log/slog"
	"net/http"
	"os"
	"os/signal"
	"strings"
	"syscall"
	"time"

	"github.com/twmb/franz-go/pkg/kgo"

	"github.com/Leo-Zh9/compair/services/api/internal/api"
	"github.com/Leo-Zh9/compair/services/api/internal/blob"
	"github.com/Leo-Zh9/compair/services/api/internal/events"
	"github.com/Leo-Zh9/compair/services/api/internal/jobs"
	"github.com/Leo-Zh9/compair/services/api/internal/metrics"
	"github.com/Leo-Zh9/compair/services/api/internal/store"
)

func main() {
	log := slog.New(slog.NewJSONHandler(os.Stdout, nil)).With("service", "compair-api")
	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()

	s, err := store.New(ctx, env("DATABASE_URL", "postgres://compair@localhost:55432/compair_dev"))
	if err != nil {
		log.Error("database", "err", err)
		os.Exit(1)
	}
	blobs, err := blob.Open(env("COMPAIR_STORAGE", "file:///tmp/compair-blobs"))
	if err != nil {
		log.Error("storage", "err", err)
		os.Exit(1)
	}
	roles := env("COMPAIR_ROLES", "api,jobs,relay")
	has := func(r string) bool { return strings.Contains(","+roles+",", ","+r+",") }
	broker := events.NewBroker()
	activity := events.Activity{Pool: s.Pool}

	if has("relay") {
		var pub events.Publisher
		if brokers := os.Getenv("COMPAIR_KAFKA"); brokers != "" {
			list := strings.Split(brokers, ",")
			c, err := kgo.NewClient(kgo.SeedBrokers(list...), kgo.RequiredAcks(kgo.AllISRAcks()), kgo.AllowAutoTopicCreation())
			if err != nil {
				log.Error("kafka", "err", err)
				os.Exit(1)
			}
			defer c.Close()
			pub = events.KafkaPublisher{C: c}
			host, _ := os.Hostname()
			// Every API instance sees every event for its SSE clients: one group per instance.
			go events.Consume(ctx, list, "compair-sse-"+host, jobs.Topic, broker.Handle, log)
			go events.Consume(ctx, list, events.ActivityConsumer, jobs.Topic, activity.Handle, log)
		} else {
			log.Warn("COMPAIR_KAFKA not set: events go to in-process consumers")
			pub = events.LocalPublisher{Handlers: []func(context.Context, events.Event) error{broker.Handle, activity.Handle}}
		}
		go (&events.Relay{Pool: s.Pool, Pub: pub, Log: log}).Run(ctx)
	}
	if has("jobs") {
		n := 2
		for i := 0; i < n; i++ {
			r := &jobs.Runner{S: s, Blobs: blobs, Lease: 60 * time.Second, Log: log}
			go r.Run(ctx)
		}
	}
	go func() {
		t := time.NewTicker(5 * time.Second)
		defer t.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-t.C:
				rows, err := s.Pool.Query(ctx, `select kind, state::text, jobs from v_job_queue`)
				if err != nil {
					continue
				}
				metrics.QueueDepth.Reset()
				for rows.Next() {
					var k, st string
					var n float64
					rows.Scan(&k, &st, &n)
					metrics.QueueDepth.WithLabelValues(k, st).Set(n)
				}
				rows.Close()
			}
		}
	}()
	srv := &http.Server{Addr: ":" + env("PORT", "8080"), Handler: (&api.Server{Pool: s.Pool, Broker: broker, Log: log}).Handler(),
		ReadHeaderTimeout: 10 * time.Second}
	go func() {
		<-ctx.Done()
		sh, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		srv.Shutdown(sh)
	}()
	log.Info("listening", "addr", srv.Addr, "roles", roles)
	if err := srv.ListenAndServe(); err != nil && err != http.ErrServerClosed {
		log.Error("http", "err", err)
		os.Exit(1)
	}
}

func env(k, d string) string {
	if v := os.Getenv(k); v != "" {
		return v
	}
	return d
}
