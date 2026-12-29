// Package blob stores original CAD files and generated artifacts. Keys are
// content-addressed ("step/<sha256>", "glb/<sha256>"), so objects are never rewritten.
package blob

import (
	"bytes"
	"context"
	"fmt"
	"io"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/minio/minio-go/v7"
	"github.com/minio/minio-go/v7/pkg/credentials"
)

type Store interface {
	Put(ctx context.Context, key string, data []byte, contentType string) error
	Get(ctx context.Context, key string) (io.ReadCloser, error)
}

// Open parses COMPAIR_STORAGE: file:///abs/dir or s3://bucket?endpoint=host:9000&secure=false
// with credentials from S3_ACCESS_KEY and S3_SECRET_KEY.
func Open(spec string) (Store, error) {
	u, err := url.Parse(spec)
	if err != nil {
		return nil, err
	}
	switch u.Scheme {
	case "file":
		return &fileStore{root: u.Path}, os.MkdirAll(u.Path, 0o755)
	case "s3":
		q := u.Query()
		c, err := minio.New(q.Get("endpoint"), &minio.Options{
			Creds:  credentials.NewStaticV4(os.Getenv("S3_ACCESS_KEY"), os.Getenv("S3_SECRET_KEY"), ""),
			Secure: q.Get("secure") == "true",
		})
		if err != nil {
			return nil, err
		}
		return &s3Store{c: c, bucket: u.Host}, ensureBucket(c, u.Host)
	}
	return nil, fmt.Errorf("unsupported storage %q", spec)
}

type fileStore struct{ root string }

func (f *fileStore) path(key string) (string, error) {
	if strings.Contains(key, "..") {
		return "", fmt.Errorf("bad key %q", key)
	}
	return filepath.Join(f.root, filepath.FromSlash(key)), nil
}

func (f *fileStore) Put(_ context.Context, key string, data []byte, _ string) error {
	p, err := f.path(key)
	if err != nil {
		return err
	}
	if _, err := os.Stat(p); err == nil {
		return nil // content-addressed: already there
	}
	if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
		return err
	}
	tmp := p + ".tmp"
	if err := os.WriteFile(tmp, data, 0o444); err != nil {
		return err
	}
	return os.Rename(tmp, p)
}

func (f *fileStore) Get(_ context.Context, key string) (io.ReadCloser, error) {
	p, err := f.path(key)
	if err != nil {
		return nil, err
	}
	return os.Open(p)
}

type s3Store struct {
	c      *minio.Client
	bucket string
}

func (s *s3Store) Put(ctx context.Context, key string, data []byte, ct string) error {
	_, err := s.c.PutObject(ctx, s.bucket, key, bytes.NewReader(data), int64(len(data)), minio.PutObjectOptions{ContentType: ct})
	return err
}

func (s *s3Store) Get(ctx context.Context, key string) (io.ReadCloser, error) {
	return s.c.GetObject(ctx, s.bucket, key, minio.GetObjectOptions{})
}

func ReadAll(ctx context.Context, s Store, key string) ([]byte, error) {
	r, err := s.Get(ctx, key)
	if err != nil {
		return nil, err
	}
	defer r.Close()
	return io.ReadAll(r)
}

func ensureBucket(c *minio.Client, bucket string) error {
	ctx := context.Background()
	var err error
	for i := 0; i < 30; i++ {
		var ok bool
		if ok, err = c.BucketExists(ctx, bucket); err == nil && ok {
			return nil
		}
		if err == nil {
			if err = c.MakeBucket(ctx, bucket, minio.MakeBucketOptions{}); err == nil {
				return nil
			}
		}
		time.Sleep(time.Second)
	}
	return fmt.Errorf("bucket %s: %w", bucket, err)
}
