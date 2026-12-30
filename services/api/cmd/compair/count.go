package main

import (
	"net/http"
	"os"
	"strings"
	"time"
)

var counter = "https://compair-cad.vercel.app/api/used/"

// countRun tells the site that a command finished. It sends the word "command-line" and nothing about the files.
// DO_NOT_TRACK=1 turns it off, and the workflows of this repository do not count.
func countRun() {
	if off := os.Getenv("DO_NOT_TRACK"); off != "" && off != "0" || os.Getenv("GITHUB_REPOSITORY") == "Leo-Zh9/compair" {
		return
	}
	client := http.Client{Timeout: time.Second}
	// The result is written already, so a count that does not arrive changes nothing.
	if answer, err := client.Post(counter, "text/plain", strings.NewReader("command-line")); err == nil {
		answer.Body.Close()
	}
}
