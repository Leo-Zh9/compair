package geomexec

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"strings"

	"github.com/Leo-Zh9/compair/services/api/internal/extraction"
)

// The worker's geometry ID identifies kernel data, not the serialized B-rep.
// Attest the actual written bytes separately, in a new cache namespace so an
// older process can continue reading its own immutable extraction.
const artifactCacheVersion = "-artifacts-v1"
const artifactManifest = "artifacts.json"
const maxArtifacts = 40001
const maxArtifactBytes = int64(16 * 1024 * 1024 * 1024)
const maxArtifactManifestBytes = 16 * 1024 * 1024

// The worker defaults to 20,000 definitions and 200,000 instances. Retain
// substantial room for their metadata while bounding allocation before parse.
const maxExtractionManifestBytes = 256 * 1024 * 1024

type artifactPin struct {
	Path   string `json:"path"`
	Bytes  int64  `json:"bytes"`
	SHA256 string `json:"sha256"`
}
type artifactEvidence struct {
	Schema int           `json:"schema"`
	Files  []artifactPin `json:"files"`
}

func geometryID(value string) bool {
	decoded, err := hex.DecodeString(value)
	return err == nil && len(decoded) == sha256.Size && value == strings.ToLower(value)
}

func boundedDirectory(path string, limit int) ([]os.DirEntry, error) {
	f, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	entries, err := f.ReadDir(limit + 1)
	if err != nil && err != io.EOF {
		return nil, err
	}
	if len(entries) > limit {
		return nil, errors.New("too many extraction entries")
	}
	return entries, nil
}

// Only paths produced by the worker protocol are eligible. Older compatible
// workers may omit source provenance; for those, attest actual emitted files
// without asserting they produced a complete artifact set.
func artifactPaths(dir string, e *extraction.Extraction) ([]string, error) {
	expected := map[string]bool{"extraction.json": true}
	if e.Source.SHA256 != "" {
		for _, d := range e.Definitions {
			if d.Kind != "part" {
				continue
			}
			if !geometryID(d.Geometry) {
				return nil, errors.New("invalid geometry ID in extraction")
			}
			expected["geom/"+d.Geometry+".brep"] = true
			expected["mesh/"+d.Geometry+".glb"] = true
			if len(expected) > maxArtifacts {
				return nil, errors.New("too many extraction artifacts")
			}
		}
	}
	paths := []string{"extraction.json"}
	roots, err := boundedDirectory(dir, 4)
	if err != nil {
		return nil, err
	}
	for _, root := range roots {
		switch root.Name() {
		case "extraction.json", artifactManifest:
			if !root.Type().IsRegular() {
				return nil, errors.New("unsafe extraction manifest")
			}
		case "geom", "mesh":
			if !root.IsDir() || root.Type()&os.ModeSymlink != 0 {
				return nil, errors.New("unsafe artifact directory")
			}
			entries, err := boundedDirectory(filepath.Join(dir, root.Name()), maxArtifacts-len(paths))
			if err != nil {
				return nil, err
			}
			for _, entry := range entries {
				ext := ".brep"
				if root.Name() == "mesh" {
					ext = ".glb"
				}
				name, ok := strings.CutSuffix(entry.Name(), ext)
				if !ok || !geometryID(name) || !entry.Type().IsRegular() {
					return nil, errors.New("unsafe extraction artifact")
				}
				path := root.Name() + "/" + entry.Name()
				if e.Source.SHA256 != "" && !expected[path] {
					return nil, errors.New("unexpected extraction artifact")
				}
				paths = append(paths, path)
				if len(paths) > maxArtifacts {
					return nil, errors.New("too many extraction artifacts")
				}
			}
		default:
			return nil, errors.New("unexpected extraction entry")
		}
	}
	if e.Source.SHA256 != "" && len(paths) != len(expected) {
		return nil, errors.New("incomplete extraction artifacts")
	}
	slices.Sort(paths)
	return paths, nil
}

func (r *Runner) pinArtifact(dir, path string, room int64, buf []byte) (artifactPin, error) {
	file := filepath.Join(dir, filepath.FromSlash(path))
	info, err := os.Lstat(file)
	if err != nil {
		return artifactPin{}, err
	}
	if !info.Mode().IsRegular() || info.Size() <= 0 || info.Size() > room {
		return artifactPin{}, errors.New("invalid extraction artifact size or type")
	}
	f, err := os.Open(file)
	if err != nil {
		return artifactPin{}, err
	}
	defer f.Close()
	h := sha256.New()
	var n int64
	for {
		if r.left() <= 0 {
			return artifactPin{}, ErrTime
		}
		read, err := f.Read(buf)
		n += int64(read)
		if n > info.Size() {
			return artifactPin{}, errors.New("extraction artifact grew during validation")
		}
		_, _ = h.Write(buf[:read])
		if err == io.EOF {
			break
		}
		if err != nil {
			return artifactPin{}, err
		}
	}
	if n != info.Size() {
		return artifactPin{}, errors.New("extraction artifact changed during validation")
	}
	return artifactPin{Path: path, Bytes: n, SHA256: hex.EncodeToString(h.Sum(nil))}, nil
}

func (r *Runner) artifactEvidence(dir string, e *extraction.Extraction) (artifactEvidence, error) {
	paths, err := artifactPaths(dir, e)
	if err != nil {
		return artifactEvidence{}, err
	}
	out := artifactEvidence{Schema: 1, Files: make([]artifactPin, 0, len(paths))}
	room := maxArtifactBytes
	buf := make([]byte, 64*1024)
	for _, path := range paths {
		pin, err := r.pinArtifact(dir, path, room, buf)
		if err != nil {
			return artifactEvidence{}, err
		}
		out.Files = append(out.Files, pin)
		room -= pin.Bytes
	}
	return out, nil
}

func (r *Runner) writeArtifactEvidence(dir string, e *extraction.Extraction) error {
	evidence, err := r.artifactEvidence(dir, e)
	if err != nil {
		return err
	}
	b, err := json.Marshal(evidence)
	if err != nil || len(b) > maxArtifactManifestBytes {
		return errors.New("invalid artifact evidence size")
	}
	return os.WriteFile(filepath.Join(dir, artifactManifest), b, 0o600)
}

func (r *Runner) verifiedExtraction(dir, sum string) (*extraction.Extraction, error) {
	e, err := loadExtraction(dir, sum)
	if err != nil {
		return nil, err
	}
	path := filepath.Join(dir, artifactManifest)
	info, err := os.Lstat(path)
	if err != nil {
		return nil, err
	}
	if !info.Mode().IsRegular() || info.Size() <= 0 || info.Size() > maxArtifactManifestBytes {
		return nil, errors.New("missing or invalid artifact evidence")
	}
	f, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	b, err := io.ReadAll(io.LimitReader(f, maxArtifactManifestBytes+1))
	if err != nil {
		return nil, err
	}
	if len(b) > maxArtifactManifestBytes {
		return nil, errors.New("invalid artifact evidence size")
	}
	var saved artifactEvidence
	parser := json.NewDecoder(bytes.NewReader(b))
	parser.DisallowUnknownFields()
	if err := parser.Decode(&saved); err != nil || saved.Schema != 1 || len(saved.Files) > maxArtifacts {
		return nil, errors.New("invalid artifact evidence")
	}
	canonical, err := json.Marshal(saved)
	if err != nil || !bytes.Equal(canonical, b) {
		return nil, errors.New("noncanonical artifact evidence")
	}
	actual, err := r.artifactEvidence(dir, e)
	if err != nil {
		return nil, err
	}
	if !reflect.DeepEqual(actual, saved) {
		return nil, errors.New("extraction artifact digest differs")
	}
	return e, nil
}

// A deadline or filesystem I/O error does not establish corruption. Leave
// the existing entry alone rather than treating an inaccessible file as bad.
func unavailableCache(err error) bool {
	if errors.Is(err, ErrTime) {
		return true
	}
	var path *os.PathError
	return errors.As(err, &path) && !errors.Is(err, os.ErrNotExist)
}
