package main

import (
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"testing"
	"time"
)

func TestMain(m *testing.M) {
	os.Setenv("DO_NOT_TRACK", "1") // also for the programs that tests start
	os.Exit(m.Run())
}

func TestCountRun(t *testing.T) {
	sent := make(chan string, 10)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		sent <- r.Method + " " + r.Header.Get("Origin") + string(body)
		w.WriteHeader(http.StatusInternalServerError)
	}))
	defer server.Close()
	defer func(was string) { counter = was }(counter)
	counter = server.URL
	for _, c := range []struct {
		off, repository string
		want            int
	}{{"", "", 1}, {"0", "acme/robot", 1}, {"1", "", 0}, {"true", "", 0}, {"", "Leo-Zh9/compair", 0}} {
		t.Setenv("DO_NOT_TRACK", c.off)
		t.Setenv("GITHUB_REPOSITORY", c.repository)
		countRun()
		if len(sent) != c.want {
			t.Errorf("%+v: %d counts", c, len(sent))
		}
		for len(sent) > 0 {
			if got := <-sent; got != "POST command-line" {
				t.Errorf("sent %q", got)
			}
		}
	}
}

func TestCountRunDoesNotWaitLong(t *testing.T) {
	stop := make(chan struct{})
	server := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) { <-stop }))
	defer server.Close()
	defer close(stop)
	defer func(was string) { counter = was }(counter)
	counter = server.URL
	t.Setenv("DO_NOT_TRACK", "")
	t.Setenv("GITHUB_REPOSITORY", "")
	start := time.Now()
	countRun()
	if took := time.Since(start); took > 3*time.Second {
		t.Errorf("waited %s", took)
	}
}
