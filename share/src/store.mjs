// The storage interface of the service, for Workers KV. A piece is stored under s/<id>/<i> and is
// opaque: encrypted before it left the sender. `meta` is { n, bytes }: the pieces and the bytes of
// the whole share.
export function kvStore(kv) {
  return {
    // `body` is a stream. The store deletes the piece by itself at `until`, in seconds since 1970.
    put: (key, body, { until, meta }) => kv.put(key, body, { expiration: until, metadata: meta }),
    // 30 seconds is the shortest time for which the store lets a location remember an answer, also
    // the answer "not there".
    async get(key) {
      const { value, metadata } = await kv.getWithMetadata(key, { type: "stream", cacheTtl: 30 });
      return value === null ? null : { body: value, meta: metadata };
    },
    remove: (keys) => Promise.all(keys.map((key) => kv.delete(key))),
  };
}
