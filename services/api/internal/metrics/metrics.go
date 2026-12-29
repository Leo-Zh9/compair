// Package metrics defines the Prometheus metrics the service exports.
package metrics

import (
	"github.com/prometheus/client_golang/prometheus"
	"github.com/prometheus/client_golang/prometheus/promauto"
)

var (
	Jobs = promauto.NewCounterVec(prometheus.CounterOpts{Name: "compair_jobs_total", Help: "Go jobs finished"}, []string{"kind", "outcome"})
	JobSeconds = promauto.NewHistogramVec(prometheus.HistogramOpts{Name: "compair_job_seconds", Help: "Go job duration",
		Buckets: []float64{.01, .05, .1, .5, 1, 2, 5, 10, 30, 60}}, []string{"kind"})
	LeasesExpired = promauto.NewCounter(prometheus.CounterOpts{Name: "compair_job_leases_expired_total", Help: "Jobs requeued after a lease expired"})
	CacheLookups  = promauto.NewCounterVec(prometheus.CounterOpts{Name: "compair_analysis_cache_lookups_total", Help: "Analysis cache lookups"}, []string{"result"})
	OutboxPublished = promauto.NewCounter(prometheus.CounterOpts{Name: "compair_outbox_published_total", Help: "Events published to Kafka"})
	OutboxLag = promauto.NewGauge(prometheus.GaugeOpts{Name: "compair_outbox_lag_seconds", Help: "Age of the oldest unpublished outbox event"})
	OutboxPending = promauto.NewGauge(prometheus.GaugeOpts{Name: "compair_outbox_pending", Help: "Unpublished outbox events"})
	ConsumerLag = promauto.NewGaugeVec(prometheus.GaugeOpts{Name: "compair_consumer_lag_records", Help: "Records behind the partition end"}, []string{"consumer", "partition"})
	ConsumerProcessed = promauto.NewCounterVec(prometheus.CounterOpts{Name: "compair_consumer_events_total", Help: "Consumed events"}, []string{"consumer", "outcome"})
	QueueDepth = promauto.NewGaugeVec(prometheus.GaugeOpts{Name: "compair_job_queue_depth", Help: "Jobs by kind and state"}, []string{"kind", "state"})
	HTTPSeconds = promauto.NewHistogramVec(prometheus.HistogramOpts{Name: "compair_http_seconds", Help: "HTTP request latency",
		Buckets: prometheus.DefBuckets}, []string{"route", "code"})
	QuerySeconds = promauto.NewHistogramVec(prometheus.HistogramOpts{Name: "compair_db_query_seconds", Help: "Database query latency",
		Buckets: []float64{.0005, .001, .005, .01, .05, .1, .5, 1}}, []string{"query"})
)
