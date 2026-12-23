package main

import (
	"flag"
	"fmt"
	"os"
	"path/filepath"

	"github.com/Leo-Zh9/datum/services/api/internal/geomexec"
)

// describeCmd says what is in one STEP file, for a file that has no other revision to compare it with.
// site/scripts/review.mjs --describe writes the same JSON for the other formats.
func describeCmd(args []string) {
	fs := flag.NewFlagSet("describe", flag.ExitOnError)
	jsonOutput := fs.String("json-output", "", "write the JSON to this file instead of printing it")
	limit := fs.Duration("time-limit", 0, "give up after this long, for example 90s; 0 means no limit")
	fs.Parse(args)
	if fs.NArg() < 1 || fs.NArg() > 2 {
		fmt.Fprintln(os.Stderr, "usage: datum describe [-json-output FILE] [-time-limit 90s] FILE.step\n       datum describe [-json-output FILE] [-time-limit 90s] REV PATH")
		os.Exit(2)
	}
	g := geomexec.New()
	g.Deadline = deadline(*limit)
	file := fs.Arg(0)
	var out []byte
	err := func() error {
		if fs.NArg() == 2 {
			dir, err := os.MkdirTemp("", "datum-describe-")
			if err != nil {
				return err
			}
			defer os.RemoveAll(dir)
			file = filepath.Join(dir, "added.step")
			if err := gitShow(fs.Arg(0), fs.Arg(1), file); err != nil {
				return err
			}
		}
		var err error
		if out, err = g.Describe(file); err != nil {
			return err
		}
		if *jsonOutput != "" {
			return os.WriteFile(*jsonOutput, out, 0o644)
		}
		fmt.Println(string(out))
		return nil
	}()
	if err != nil {
		fail(err)
	}
}
