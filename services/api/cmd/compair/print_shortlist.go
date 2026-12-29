package main

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"math"
	"os"
	"os/exec"
	"path/filepath"
	"sort"
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/Leo-Zh9/compair/services/api/internal/diff"
	"github.com/Leo-Zh9/compair/services/api/internal/geomexec"
)

// A shortlist is advisory, not an assertion of equivalence or permission to print.
// Pins describe bytes available to this invocation; a staged manifest is not an
// independently authenticated Git tree and a Git blob can be an LFS pointer.
type shortlistPin struct {
	SHA256 string `json:"sha256"`
	Bytes  int64  `json:"bytes"`
}

type shortlistStep struct {
	Index          int               `json:"index"`
	Label          string            `json:"label"`
	BasePath       string            `json:"base_path,omitempty"`
	HeadPath       string            `json:"head_path,omitempty"`
	Base           *shortlistPin     `json:"base,omitempty"`
	Head           *shortlistPin     `json:"head,omitempty"`
	Report         *shortlistPin     `json:"supplied_report,omitempty"`
	ReportSource   string            `json:"report_source"`
	EvidenceSHA256 string            `json:"report_evidence_sha256,omitempty"`
	PinState       map[string]string `json:"pin_state"`
	State          string            `json:"state"`
	Reason         string            `json:"reason,omitempty"`
}

type shortlistFile struct {
	Path     string        `json:"path"`
	GitBlob  string        `json:"git_blob,omitempty"`
	Changed  bool          `json:"changed_in_git"`
	Resolved *shortlistPin `json:"resolved_file,omitempty"`
	PinState string        `json:"pin_state"`
	Reason   string        `json:"reason,omitempty"`
}

type shortlistCandidate struct {
	Step        int      `json:"step"`
	Definition  string   `json:"definition,omitempty"`
	Part        string   `json:"part"`
	Quantity    int      `json:"quantity,omitempty"`
	Change      string   `json:"change"`
	Status      string   `json:"status"`
	Files       []string `json:"stl_files"`
	Reason      string   `json:"reason,omitempty"`
	MaxMM       *float64 `json:"sampled_max_mm,omitempty"`
	MirrorMaxMM *float64 `json:"mirror_sampled_max_mm,omitempty"`
	VertexMaxMM *float64 `json:"vertex_sampled_max_mm,omitempty"`
}

type printShortlist struct {
	Format           string               `json:"format"`
	State            string               `json:"state"`
	Reason           string               `json:"reason,omitempty"`
	Scope            string               `json:"scope"`
	Source           string               `json:"inventory_source"`
	Directory        string               `json:"directory"`
	BaseCommit       string               `json:"base_commit,omitempty"`
	HeadCommit       string               `json:"head_commit,omitempty"`
	MatcherAlgorithm string               `json:"matcher_cache_algorithm,omitempty"`
	Limits           map[string]float64   `json:"limits"`
	Steps            []shortlistStep      `json:"steps"`
	Files            []shortlistFile      `json:"files"`
	Candidates       []shortlistCandidate `json:"candidates"`
	Unexplained      []string             `json:"unexplained_changed_stls"`
}

// Pin reads are optional, bounded and streaming; no additional LFS requests or
// cache materialization. Missing bytes are explicitly disclosed in the output.
const shortlistPinBudget = int64(512 << 20)

func gitCommit(rev string) (string, error) {
	out, err := exec.Command("git", "rev-parse", "--verify", "--end-of-options", rev+"^{commit}").Output()
	if err != nil {
		return "", fmt.Errorf("could not resolve revision %s: %w", rev, err)
	}
	return strings.TrimSpace(string(out)), nil
}

func gitObjectID(s string) bool {
	if len(s) != 40 && len(s) != 64 {
		return false
	}
	_, err := hex.DecodeString(s)
	return err == nil && s == strings.ToLower(s)
}

// Inspect only bytes already read. An unfinished leading marker cannot establish
// that the source is resolved model data, even if it later hashes successfully.
func shortlistPrefixReason(prefix []byte, truncated bool) string {
	if truncated {
		for i := len(prefix) - 1; i >= max(0, len(prefix)-3); i-- {
			if utf8.RuneStart(prefix[i]) {
				if !utf8.FullRune(prefix[i:]) {
					prefix = prefix[:i]
				}
				break
			}
		}
	}
	leading := bytes.TrimLeftFunc(prefix, func(r rune) bool { return unicode.IsSpace(r) || r == '\ufeff' })
	fields := bytes.Fields(leading)
	version := []byte("version")
	marker := []byte("https://git-lfs.github.com/spec/v")
	if len(fields) >= 2 && bytes.Equal(fields[0], version) && bytes.HasPrefix(fields[1], marker) {
		return "unresolved Git LFS pointer"
	}
	if truncated {
		if len(fields) == 0 ||
			(len(fields) == 1 && (bytes.Equal(fields[0], version) ||
				(bytes.Equal(leading, fields[0]) && bytes.HasPrefix(version, fields[0])))) ||
			(len(fields) == 2 && bytes.Equal(fields[0], version) &&
				bytes.HasSuffix(leading, fields[1]) && bytes.HasPrefix(marker, fields[1])) {
			return "unverified leading bytes"
		}
	}
	return ""
}

func pinShortlistFile(path string, budget *int64) (*shortlistPin, string) {
	info, err := os.Stat(path)
	if err != nil || !info.Mode().IsRegular() || info.Size() <= 0 {
		return nil, "bytes unavailable"
	}
	if info.Size() > *budget {
		return nil, "pin read budget exceeded"
	}
	f, err := os.Open(path)
	if err != nil {
		return nil, "bytes unavailable"
	}
	defer f.Close()
	var prefix [4096]byte
	nPrefix, prefixErr := io.ReadFull(f, prefix[:min(int64(len(prefix)), info.Size())])
	*budget -= int64(nPrefix)
	if prefixErr != nil {
		return nil, "bytes changed or could not be read"
	}
	if reason := shortlistPrefixReason(prefix[:nPrefix], int64(nPrefix) < info.Size()); reason != "" {
		return nil, reason
	}
	h := sha256.New()
	_, _ = h.Write(prefix[:nPrefix])
	remainder, err := io.Copy(h, io.LimitReader(f, info.Size()-int64(nPrefix)))
	*budget -= remainder
	n := int64(nPrefix) + remainder
	after, statErr := f.Stat()
	if err != nil || statErr != nil || n != info.Size() || after.Size() != info.Size() || !after.ModTime().Equal(info.ModTime()) {
		return nil, "bytes changed or could not be read"
	}
	return &shortlistPin{SHA256: hex.EncodeToString(h.Sum(nil)), Bytes: n}, ""
}

func newPrintShortlist(p *prints, steps []reprintStep, staged bool) *printShortlist {
	source := "git_inventory"
	if staged {
		source = "staged_manifest"
	}
	r := &printShortlist{
		Format: "compair.print-shortlist/1", State: "not_checked", Scope: "size_filtered_advisory",
		Source: source, Directory: p.Dir, BaseCommit: p.BaseCommit, HeadCommit: p.HeadCommit,
		Limits: map[string]float64{"volume_relative": stlVolumeTol, "area_relative": stlAreaTol,
			"sampled_distance_mm": geomexec.PrintMatchTolMM, "match_budget_seconds": defaultPrintMatchBudget.Seconds(), "pin_read_bytes": float64(shortlistPinBudget)},
		Steps: []shortlistStep{}, Files: []shortlistFile{}, Candidates: []shortlistCandidate{}, Unexplained: []string{},
	}
	for i, s := range steps {
		label := s.Name
		if label == "" {
			label = s.HeadPath
		}
		if label == "" {
			label = filepath.Base(s.Head)
		}
		if label == "." || label == "" {
			label = "STEP file"
		}
		reportSource := "computed"
		if s.Report != "" {
			reportSource = "supplied_unverified"
		}
		r.Steps = append(r.Steps, shortlistStep{Index: i, Label: label, BasePath: s.BasePath,
			HeadPath: s.HeadPath, ReportSource: reportSource, State: "not_checked", Reason: s.Reason, PinState: map[string]string{"base": "not_checked", "head": "not_checked"}})
	}
	if !gitObjectID(r.BaseCommit) {
		r.BaseCommit = ""
	}
	if !gitObjectID(r.HeadCommit) {
		r.HeadCommit = ""
	}
	return r
}

func (r *printShortlist) report(i int, report *diff.Report) {
	if r == nil {
		return
	}
	b, err := json.Marshal(report)
	if err == nil {
		r.Steps[i].EvidenceSHA256 = fmt.Sprintf("%x", sha256.Sum256(b))
		r.Steps[i].PinState["normalized_evidence"] = "computed"
	} else {
		r.Steps[i].PinState["normalized_evidence"] = "unavailable"
	}
}

func finiteDistance(v *float64) *float64 {
	if v == nil || math.IsNaN(*v) || math.IsInf(*v, 0) || *v < 0 {
		return nil
	}
	return v
}

func (r *printShortlist) add(step int, definition, part string, quantity int, change, status string, files []string, reason string, measurement *geomexec.PrintMatchResult) {
	if r == nil {
		return
	}
	paths := append([]string{}, files...)
	sort.Strings(paths)
	row := shortlistCandidate{Step: step, Definition: definition, Part: part, Quantity: quantity, Change: change, Status: status, Files: paths, Reason: reason}
	if measurement != nil {
		row.MaxMM, row.MirrorMaxMM, row.VertexMaxMM = finiteDistance(measurement.MaxMM), finiteDistance(measurement.MirrorMaxMM), finiteDistance(measurement.VertexMaxMM)
	}
	r.Candidates = append(r.Candidates, row)
}

func (r *printShortlist) pins(folder string, p *prints, steps []reprintStep) {
	budget := shortlistPinBudget
	for i, s := range steps {
		if r.State == "not_checked" || s.Reason != "" {
			continue
		}
		pin := func(name, path string) *shortlistPin {
			value, reason := pinShortlistFile(path, &budget)
			if value != nil {
				r.Steps[i].PinState[name] = "observed_file_bytes"
			} else {
				r.Steps[i].PinState[name] = reason
			}
			return value
		}
		r.Steps[i].Base = pin("base", s.Base)
		r.Steps[i].Head = pin("head", s.Head)
		if s.Report != "" {
			r.Steps[i].Report = pin("supplied_report", s.Report)
		}
	}
	changed := map[string]bool{}
	for _, path := range p.Changed {
		changed[path] = true
	}
	files := append([]*stlFile{}, p.Files...)
	sort.Slice(files, func(i, j int) bool { return files[i].Path < files[j].Path })
	// Only candidate and unexplained bytes matter to the shortlist; the other
	// inventory entries retain their Git object identifier, not a resolved pin.
	wanted := map[string]bool{}
	for _, row := range r.Candidates {
		for _, path := range row.Files {
			wanted[path] = true
		}
	}
	for _, path := range r.Unexplained {
		wanted[path] = true
	}
	type pinned struct {
		value  *shortlistPin
		reason string
	}
	known := map[string]pinned{}
	for _, f := range files {
		row := shortlistFile{Path: f.Path, Changed: changed[f.Path], PinState: "not_requested"}
		if gitObjectID(f.Blob) {
			row.GitBlob = f.Blob
		}
		if f.NotChecked != "" || f.Error != "" || f.Shape == nil {
			row.PinState, row.Reason = "not_checked", cleanReason(f.NotChecked)
			if row.Reason == "" {
				row.Reason = "file not read"
			}
		} else if wanted[f.Path] {
			row.PinState = "not_available"
			if gitObjectID(f.Blob) {
				item, ok := known[f.Blob]
				if !ok {
					path := filepath.Join(folder, f.Blob)
					if info, err := os.Lstat(path); err == nil && info.Mode().IsRegular() {
						item.value, item.reason = pinShortlistFile(path, &budget)
					} else {
						item.reason = "resolved bytes not staged"
					}
					known[f.Blob] = item
				}
				row.Resolved, row.Reason = item.value, item.reason
				if row.Resolved != nil {
					row.PinState = "resolved_bytes"
				}
			} else {
				row.Reason = "invalid blob identifier"
			}
		}
		r.Files = append(r.Files, row)
	}
	sort.SliceStable(r.Candidates, func(i, j int) bool {
		a, b := r.Candidates[i], r.Candidates[j]
		if a.Step != b.Step {
			return a.Step < b.Step
		}
		if a.Definition != b.Definition {
			return a.Definition < b.Definition
		}
		if a.Status != b.Status {
			return a.Status < b.Status
		}
		if strings.Join(a.Files, "\x00") != strings.Join(b.Files, "\x00") {
			return strings.Join(a.Files, "\x00") < strings.Join(b.Files, "\x00")
		}
		if a.Part != b.Part {
			return a.Part < b.Part
		}
		left, _ := json.Marshal(a)
		right, _ := json.Marshal(b)
		return bytes.Compare(left, right) < 0
	})
}
