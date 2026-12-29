# Compair share service

A small Cloudflare Worker that keeps the encrypted result of a comparison for 7 days, so that a link
can open the same review without the CAD files. It has no dependencies.

The site does not use it yet, and uploads are switched off in the committed settings. The service
has not run on Cloudflare yet: the tests run under Node with stand-ins for the platform, and
[Before uploads are switched on](#before-uploads-are-switched-on) lists what a deployment has to show.

## What is stored

- **Opaque pieces.** The service is made for results that are encrypted in the sender's browser,
  with the key behind the `#` of the link, which a browser never sends. So neither this service nor
  the storage gets a key. The service does no encryption. It stores the bytes, returns them, and
  deletes them for the sharer.
- **Per piece**, in Workers KV under `s/<id>/<i>`: the bytes, the number of pieces and the size of the
  whole share. Each piece is written with an expiry 7 days after the minute in which the share was
  made, so that the store deletes it by itself.
- **Per share**, in the gate (a Durable Object): the id, the time, the size, how often each piece
  was tried, which pieces are stored, and the SHA-256 hashes of two tokens. The tokens themselves
  are given to the sender once and are not kept.
- **Per day**: the bytes stored, the pieces handed to the store and the pieces removed from it.
- **Per sender and day**: the requests for room, the times at which shares began, the bytes stored
  and the pieces removed, under the sender's fingerprint. The fingerprint also stands beside a piece
  on its way and beside room that a share holds.

A sender is known by a fingerprint of the network address: an HMAC-SHA-256 of the UTC day and the
address under the secret `SENDER_KEY`. Of an IPv6 address the first 64 bits count, because one
network has all the rest. The address itself is never stored, and the fingerprint of one day says
nothing about the next. Everybody behind one address shares one sender's limits.

The gate wakes by itself (an alarm of the Durable Object) and removes the records of a day's senders
the next day, also when nobody calls. With the first change of a day it also removes records older
than 8 days, and records of shares whose 30 minutes are over with nothing stored.

No accounts, no cookies, no stored logs (`[observability] enabled = false`). Cloudflare, which runs
the service, sees the network address of every request. So does whoever runs
`npx wrangler@4.177.0 tail`, for as long as it runs, together with the id in the path.

The id is the minute of sharing in base 36, a hyphen, and 128 random bits. There is no list and no
search. An id gives the encrypted pieces, their size and that minute. Only the link's key opens
them.

## Requests

All paths start with `/v1`. An error is JSON: `{"error": "<code>"}`.

| Request | Does | Answers |
| --- | --- | --- |
| `POST /v1/shares` with `{"bytes": N}` | Asks whether the day and the sender have room for a share of N bytes (4,136 to 50,331,648). Writes nothing to the store. | 201 `{id, pieces, piece, upload, delete, expires}`; 400 `bad_request`; 413 `too_large`; 429 `day_full`, `sender_full` with `Retry-After`; 503 `uploads_off`, `gate_down` |
| `PUT /v1/shares/<id>/<i>` with `Authorization: Bearer <upload>` and `Content-Length` | Stores piece `i`. The length must be the agreed one: 8 MiB, or the rest for the last piece. The bytes are counted, and a body of another length is refused. | 204; 400 `bad_id`, `bad_index`, `bad_length`; 403 `bad_token`; 409 `stored`; 410 `too_late`; 411 `length_required`; 429 `attempts`, `busy`, `day_full`, `sender_full`; 503 `store_refused`, `gate_down`, `uploads_off` |
| `GET /v1/shares/<id>/<i>` | Returns piece `i` with `compair-pieces`, `compair-bytes` and `compair-expires`. | 200; 400 `bad_id`, `bad_index`; 404 `not_there`; 410 `expired`; 503 `store_refused` |
| `DELETE /v1/shares/<id>` with `Authorization: Bearer <delete>` | Removes the pieces that are stored, then forgets the share. A piece of it that ends later is removed again. | 204; 403 `bad_token`; 404 `not_there`; 429 `busy` while a piece is being stored, `day_full`, `sender_full`; 503 `store_refused`, `gate_down` |
| `GET /v1/health` | | 200 `{"ok": true, "version": "1", "uploads": "on" or "off"}` |

A `DELETE` that the gate has let in is finished also when the sender leaves before the answer.

A piece comes back as `application/octet-stream` with `Content-Disposition: attachment`,
`X-Content-Type-Options: nosniff` and `Content-Security-Policy: default-src 'none'; sandbox`, so a
browser never shows it as a page. Every answer says `Cache-Control: no-store`.

Only the origins in `ORIGINS` get CORS headers. A request from another origin is refused, except
`GET`, which is answered without CORS headers. A request with no `Origin` is served.

Workers KV is eventually consistent. Its documentation says that a change can take up to 60
seconds to show in another place, or as long as an answer may be remembered there, which this
service sets to 30 seconds. So a piece can answer 404 shortly after its upload, and can still be
served shortly after it was deleted.

## Limits

| What | Limit |
| --- | --- |
| A share | 4,136 bytes to 48 MiB, in pieces of 8 MiB, so at most 6 pieces |
| Kept | 7 days from the minute of sharing. A read is refused by the time in the id, and every piece carries that expiry in the store. |
| Time to upload | 30 minutes from the request for room; a piece can be tried 3 times |
| A piece on its way | ended after 30 seconds without a byte, and after 4 minutes in all (looked at every 10 seconds) |
| Bytes stored a day, everybody together | 100 MiB. The day is the UTC day. |
| Pieces handed to the store a day | 800 pieces, stored or not |
| Pieces removed from the store a day | 500 pieces |
| At one time | 12 pieces on their way into the store |
| A JSON request | 4,096 bytes |

Each sender has limits of their own, so that one sender cannot use up what is there for everybody:

| Per sender | Limit |
| --- | --- |
| Shares that begin (their first piece) | 5 shares in an hour and 10 shares in a day |
| Bytes stored a day | 50 MiB: half of the day, and one share of the largest size |
| Pieces on their way at one time | 3 pieces |
| Requests for room that are let in | 30 requests a day |
| Pieces removed from the store a day | 60 pieces |

Above its own limit a sender gets 429 `sender_full`, or `busy` for the pieces at one time. A refused
request is not counted. With 3 tries a piece, 10 shares are at most 180 of the 800 pieces a day.
Somebody with many networks is many senders: against that there are only the limits for everybody.

Bytes are charged when they are stored. A request for room is answered by what the day and the
sender have at that moment, and keeps nothing. A piece on its way takes room for itself. A piece
that is stored keeps room for the rest of its share for 3 minutes, but for no more than the share
has stored, when the day and the sender have that room. Deleting a share does not give its room
back to the day.

A piece whose end is not reported within 5 minutes is counted as stored. The gate then looks for it
in the store, and gives the bytes back if it is not there. If the store does not answer, it looks
again every 5 minutes until the end of the day; after that the piece stays counted.

The limits were set from the numbers on Cloudflare's pages for the Workers Free plan, read on
December 24, 2026. Whether the platform behaves as those pages say is part of what a deployment
has to show.

| Workers Free plan, per account | This service |
| --- | --- |
| Workers KV: 1,000 writes a day | 800 pieces handed to the store a day |
| Workers KV: 1,000 deletes a day | 500 pieces removed a day |
| Workers KV: 1 GB stored | 100 MiB a day for 8 days: 800 MiB |
| Workers KV: 25 MiB a value | 8 MiB a piece |
| Workers: 10 ms of processor time a request | no encryption; the bytes of a piece pass through and are counted |
| Workers: 128 MB of memory | 12 pieces of 8 MiB on their way into the store; what that needs is check 3 below |
| Workers: 100,000 requests a day | no limit of our own |
| Durable Objects: 100,000 requests and 100,000 rows written a day | 2 calls and about 8 rows for a piece, and a call for each alarm |

Those pages say that above a free limit the platform answers with an error until midnight UTC.
Where the service still runs then, it answers 503.

## Deploying

The account needs the Workers Free plan and no payment method. Add none for this service, do not
switch to a paid plan and do not enable R2: the service is built to stay inside the free limits and
to be refused above them.

You need Node 22.19 or newer. Every command runs in this folder and names the same exact version of
the tool.

1. Sign in: `npx wrangler@4.177.0 login`
2. Make the store: `npx wrangler@4.177.0 kv namespace create SHARES`. Put the id it prints into
   `wrangler.toml`, in place of the placeholder under `[[kv_namespaces]]`. If the tool offers to
   change the file itself, say no. The id is not confidential.
3. Deploy: `npx wrangler@4.177.0 deploy`. It prints the address,
   `https://compair-share.<your subdomain>.workers.dev`.
4. Give it the secret for the fingerprints of senders, without showing it or keeping a copy:
   `openssl rand -base64 32 | npx wrangler@4.177.0 secret put SENDER_KEY`. It must have 32
   characters or more. Without it uploads are refused whatever `UPLOADS` says, and all deletes
   share one sender's limit. A new value starts every sender's limits of the day afresh.
5. Look at the Worker in the dashboard: the plan is Free and logs are off.
6. `curl https://compair-share.<your subdomain>.workers.dev/v1/health` answers
   `{"ok":true,"version":"1","uploads":"off"}`.

## Switching uploads on and off

`UPLOADS = "off"` in `wrangler.toml` is the committed value. Uploads are on for the value `"on"`
and for no other, and only with the secret `SENDER_KEY`. While they are off, nobody can ask for room or store a piece. Reading and
deleting go on.

To switch uploads on, set `UPLOADS = "on"` and deploy. To switch them off, set `UPLOADS = "off"` and
deploy.

`SIGNIN` and `GITHUB_CLIENT_ID` are for a sign-in that is not part of the service yet. Nothing
reads them.

## Deleting a share by its id

The sharer deletes with the token from the upload. The owner of the account can remove any share
without it. A share has at most 6 pieces, and removing a piece that does not exist is not an error:

```sh
for i in 0 1 2 3 4 5; do
  npx wrangler@4.177.0 kv key delete "s/<id>/$i" --binding SHARES --remote
done
```

## Before uploads are switched on

The tests prove the rules of this service against stand-ins that follow Cloudflare's documentation.
They prove nothing about Cloudflare's runtime. Show these on the deployment first, with uploads on
for the time of the check:

1. `npx wrangler@4.177.0 deploy` deploys it to an account on the Workers Free plan: the Durable
   Object declared under `[exports.Gate]` is made, and its key-value storage (`ctx.storage.kv`) is
   there.
2. A share of 48 MiB goes up in 6 pieces and comes back byte for byte. This shows that counting and
   passing on 8 MiB fits into the 10 ms of processor time of a request.
3. Twelve pieces of 8 MiB at the same moment are stored, and the memory of the Worker stays within
   its 128 MB, also when more than twelve requests with a body arrive together.
4. An upload that is cut off in the middle leaves no piece, the gate hears of its end, and the piece
   can be sent again.
5. A `PUT` without `Content-Length` is refused. A body that is longer or shorter than its
   `Content-Length` is not stored: over HTTP/1.1, over HTTP/2, and with `Transfer-Encoding: chunked`
   beside a `Content-Length`.
6. An upload from a script under Node on a GitHub-hosted runner gets through. Cloudflare refuses
   some default user agents on `workers.dev` before the Worker runs.
7. The CORS preflight from the site in a browser passes, and the page can read the `compair-`
   headers.
8. After a delete, how soon a read answers 404: in the same place just after it, and from another
   network.
9. What the Worker gets when Workers KV refuses: at the 1,001st write and the 1,001st delete of a
   day and at 1 GB stored, and that the answer is 503 `store_refused`.
10. Whether a write that breaks off counts as one of the 1,000 writes of a day. The service counts
    it as one of its 800.
11. That a piece written late in its 30 minutes is gone 7 days after the share was made, as its
    expiry says.
12. How long a body may stall before the platform ends the request, and that the service ends it
    after 30 seconds without a byte.
13. A whole piece whose sender leaves before the answer: it is stored and charged.
14. A call to the gate that ran while its answer was lost: the piece is charged once.
15. A `cf-connecting-ip` header that the client sends itself does not change who the sender is, over
    IPv4 and IPv6. Two networks are two senders, and each is refused at its own limits only.
16. The alarm rings with nobody calling: the day after an upload, the gate's storage has no
    `sender/` record left.
17. A piece whose end the gate never hears of (the Worker is stopped in the middle) is counted after
    5 minutes, and the look into the store gives the bytes back when the piece is not there and
    keeps them when it is. The store must show a written piece by then.
18. A `DELETE` whose sender leaves before the answer: the pieces are removed and the share is
    forgotten.
19. Without the secret `SENDER_KEY`, health answers `"uploads":"off"`.

If 2 or 3 fails, make the pieces smaller: `PIECE` in `src/gate.mjs`. A share has at most six
pieces, and senders learn the size of a piece from the answer to `POST /v1/shares`.

## Tests

```sh
cd site && node --test scripts/share-service.test.mjs scripts/share-gate.test.mjs
```
