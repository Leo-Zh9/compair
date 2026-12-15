package analysis

import (
	"context"
	"encoding/json"
	"sync"

	"github.com/jackc/pgx/v5/pgxpool"
)

// MemoryCache is an in-process cache, for the CLI and for isolating compute cost.
type MemoryCache struct {
	mu      sync.Mutex
	m       map[string]json.RawMessage
	queries int
}

func NewMemoryCache() *MemoryCache { return &MemoryCache{m: map[string]json.RawMessage{}} }

func (c *MemoryCache) Get(keys []string) (map[string]json.RawMessage, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.queries++
	out := map[string]json.RawMessage{}
	for _, k := range keys {
		if v, ok := c.m[k]; ok {
			out[k] = v
		}
	}
	return out, nil
}

func (c *MemoryCache) Put(e map[string]Entry) error {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.queries++
	for k, v := range e {
		b, err := json.Marshal(v.Result)
		if err != nil {
			return err
		}
		c.m[k] = b
	}
	return nil
}

func (c *MemoryCache) Queries() int { return c.queries }

// PGCache reads and writes analysis_results. Writes never overwrite: a key fixes
// every input, so an existing row is already the right answer.
type PGCache struct {
	Pool    *pgxpool.Pool
	JobID   *int64
	queries int
}

func (c *PGCache) Queries() int { return c.queries }

func (c *PGCache) Get(keys []string) (map[string]json.RawMessage, error) {
	c.queries++
	rows, err := c.Pool.Query(context.Background(), `select cache_key, result from analysis_results where cache_key = any($1)`, keys)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := map[string]json.RawMessage{}
	for rows.Next() {
		var k string
		var v []byte
		if err := rows.Scan(&k, &v); err != nil {
			return nil, err
		}
		out[k] = v
	}
	return out, rows.Err()
}

func (c *PGCache) Put(e map[string]Entry) error {
	c.queries++
	var keys, types, algos []string
	var inputs, results [][]byte
	var msv []float64
	for k, v := range e {
		in, err := json.Marshal(v.Inputs)
		if err != nil {
			return err
		}
		res, err := json.Marshal(v.Result)
		if err != nil {
			return err
		}
		keys, types, algos = append(keys, k), append(types, v.Type), append(algos, v.Algo)
		inputs, results, msv = append(inputs, in), append(results, res), append(msv, v.Ms)
	}
	_, err := c.Pool.Exec(context.Background(), `insert into analysis_results (cache_key, analysis_type, algo, inputs, result, job_id, compute_ms)
		select k, t, a, i::jsonb, r::jsonb, $7, m from unnest($1::text[], $2::text[], $3::text[], $4::text[], $5::text[], $6::float8[]) as u(k, t, a, i, r, m)
		on conflict (cache_key) do nothing`, keys, types, algos, toStrings(inputs), toStrings(results), msv, c.JobID)
	return err
}

func toStrings(b [][]byte) []string {
	out := make([]string, len(b))
	for i, x := range b {
		out[i] = string(x)
	}
	return out
}
