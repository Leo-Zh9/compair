"""Blob storage matching services/api/internal/blob: file:///dir or s3://bucket?endpoint=host:port."""

from __future__ import annotations

import os
import shutil
from urllib.parse import parse_qs, urlparse


class FileStore:
    def __init__(self, root):
        self.root = root
        os.makedirs(root, exist_ok=True)

    def _path(self, key):
        if ".." in key:
            raise ValueError(key)
        return os.path.join(self.root, *key.split("/"))

    def put_file(self, key, path, content_type):
        dst = self._path(key)
        if os.path.exists(dst):
            return
        os.makedirs(os.path.dirname(dst), exist_ok=True)
        shutil.copyfile(path, dst + ".tmp")
        os.replace(dst + ".tmp", dst)

    def get_file(self, key, dst):
        shutil.copyfile(self._path(key), dst)


class S3Store:
    def __init__(self, bucket, endpoint, secure):
        from minio import Minio

        self.c = Minio(endpoint, access_key=os.environ.get("S3_ACCESS_KEY"), secret_key=os.environ.get("S3_SECRET_KEY"),
                       secure=secure)
        self.bucket = bucket
        import time

        for _ in range(30):
            try:
                if not self.c.bucket_exists(bucket):
                    self.c.make_bucket(bucket)
                return
            except Exception:
                time.sleep(1)
        raise RuntimeError(f"bucket {bucket} unavailable")

    def put_file(self, key, path, content_type):
        self.c.fput_object(self.bucket, key, path, content_type=content_type)

    def get_file(self, key, dst):
        self.c.fget_object(self.bucket, key, dst)


def open_store(spec: str):
    u = urlparse(spec)
    if u.scheme == "file":
        return FileStore(u.path)
    if u.scheme == "s3":
        q = parse_qs(u.query)
        return S3Store(u.netloc, q["endpoint"][0], q.get("secure", ["false"])[0] == "true")
    raise ValueError(f"unsupported storage {spec}")
