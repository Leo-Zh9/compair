# In-browser comparison timing (`upload-timing/`)

How long "compare your own files" takes on the live demo, https://compair-cad.vercel.app/compare/, measured from outside the page. Nothing is uploaded: the files are read in the browser, so the time is the STEP reader and the comparison, not a transfer. Raw numbers, every run and the scripts that took them are in `raw-20261216T055607Z.json`. To run them again, save the five files in its `method_sources` into `timing/` at the repo root, run `npm i playwright-core@1.66.0` in `timing/`, and start `batch.sh` from the root (`./timing/batch.sh "small large" 3`, add `fast4g` or `trace` as a third argument).

Setup: Apple M5, macOS 26.6, Google Chrome 158.0.8127.108 in new headless mode (WebGL on ANGLE Metal, the real GPU), driven by playwright-core 1.66.0, viewport 1440x900. The site is now the Next.js static export (build id `nmNxF2lAbZwBzmlY1sW3I`; the compare app is in `_next/static/immutable/chunks/1-2shgkvn2foo.js`), with the STEP reader and its worker in `vendor/occt-import-js-0.0.23-bfc67b9476/`, served with `cache-control: public, max-age=31536000, immutable`. Network: my home connection, which moved the 3.08 MB WebAssembly body at 31 to 126 Mbps across the unthrottled cold runs (median 88 Mbps, median 281 ms for the body).

## What I timed

From the click on "Compare in this browser" in the "Compare your own files" dialog, with both files already set on the dialog's two file inputs, to the next animation frame after the 3D view has drawn the new result. Picking the files and loading the page are not included: each run opened `/compare/?files=1` and waited for the page and its default sample to finish before setting the files.

The end point moved a little from the Vite measurement. There I stopped at the second animation frame after the change table and the scene were in the DOM. On the Next.js app the 3D view is unmounted when the comparison starts and mounted again with the result, and its first draw comes 67 to 89 ms after the change rows are in the DOM, after that second frame. So I stop at the frame after that first draw (the draw happens inside an animation frame, so this is the same "frame after the one that shows it" as before).

- Cold: a brand-new Chrome profile, so the reader (`occt-import-js.js` and the 7.6 MB `.wasm`, 3.08 MB with Brotli) is downloaded.
- Warm: the same profile, Chrome relaunched right after its cold run, so the reader comes from the HTTP cache and V8's compiled-code cache.

Three runs per cell, each with its own profile. Totals come from runs without tracing; the breakdown comes from a second set of runs with a Chrome trace. Tracing cost little this time: the traced medians are within 0.1 s of the untraced ones.

## Time to first result

| Pair | Cold (first visit) | Warm (repeat visit) |
|---|---|---|
| Small: `c13_combined`, 101 KB + 108 KB | 1.60 s (0.85 to 1.95) | 0.35 s (0.33 to 0.36) |
| Large: Stealthburner, 6.4 MB + 6.4 MB | 4.70 s (4.20 to 4.75) | 3.40 s (3.34 to 3.65) |
| Jubilee, 15.1 MB + 15.2 MB | 10.14 s (9.32 to 10.42) | 8.28 s (7.98 to 8.49) |

Median, with the range of three runs. The slow small cold run (1.95 s) is the one where `occt-import-js.js` took 0.6 s and the `.wasm` body came in at 31 Mbps (0.8 s).

With network throttling, Fast 4G as DevTools defines it (9 Mbps × 0.9 down, 1.5 Mbps × 0.9 up, 60 ms × 2.75 latency, so 8.1 Mbps, 1.35 Mbps, 165 ms), set through CDP after the page had loaded and confirmed to apply to the worker fetches (the body came in at 8.1 Mbps on every throttled cold run):

| Pair | Cold | Warm |
|---|---|---|
| Small | 3.98 s (3.98 to 4.38) | 0.36 s (0.33 to 0.36) |
| Large | 7.42 s (7.40 to 8.12) | 3.10 s (3.10 to 3.17) |

## Where the time goes

Each file gets its own worker and the two run in parallel, so the time is the slower file, not the sum: the two workers finished within 11 ms of each other on every traced run. Medians of the traced runs, in ms; the steps run one after another:

| Step | Small cold | Small warm | Large cold | Large warm |
|---|---|---|---|---|
| Click to the worker asking for the `.wasm` (start the worker, read the file into memory, fetch `parse-worker.js` and `occt-import-js.js`) | 1,105 | 37 | 624 | 38 |
| Fetch the `.wasm` (cold: download with streaming compile; warm: from the HTTP cache, nothing on the network) | 249 | 48 | 514 | 48 |
| Instantiate | 1 | 1 | 1 | 1 |
| Read the STEP file (`ReadStepFile` and conversion to typed arrays, slower worker) | 227 | 145 | 3,669 | 3,183 |
| of which compiling WebAssembly functions on first call | 69 | 9 | 64 | 9 |
| Compare and fill the page (main thread, last worker reply to the change rows in the DOM; includes a 30 ms pause the app takes so "Comparing…" can paint) | 41 | 40 | 59 | 58 |
| Change rows in the DOM to the 3D view's first draw | 78 | 85 | 73 | 68 |
| First draw to the next frame | 5 | 13 | 5 | 5 |
| Total (traced) | 1,696 | 363 | 4,770 | 3,397 |

I did not trace Jubilee this time.

What that says:
- Warm runs no longer touch the network for the reader. On all 21 warm runs (unthrottled, Fast 4G and traced) Chrome fetched 0 body bytes for `parse-worker.js`, `occt-import-js.js` and the `.wasm` in both workers, and the traced warm runs show `fromCache` on the `.js` and `.wasm` responses with no revalidation. That is why warm on Fast 4G is now the same as warm unthrottled (0.36 s against 0.35 s for the small pair).
- Cold, the reader is still downloaded once even though both workers ask for it at the same moment: the second request waits on the first and is answered from the cache, now without a 304.
- For small files on a first visit the time is still the network, but this time most of it went to the 28.5 KB `occt-import-js.js`, not the `.wasm`. Across the 15 unthrottled cold runs it took 30 to 1,089 ms from request to last byte (median 549 ms), with the first byte usually at about 30 ms; in the Vite runs the same file took 41 to 230 ms (median 121 ms). Fetching it with curl from the shell that evening showed the same spread (0.5 to 1.5 s, the 3 MB `.wasm` alongside at 1.7 s), so I think it is the edge or my connection for that path that night, not the page, but I did not pin it down.
- For real assemblies the time is still Open CASCADE reading the STEP file: 3.7 s cold and 3.2 s warm for a 6.4 MB file. A repeat visit reads faster because V8 brings compiled code from its cache (`wasm.GetNativeModuleFromCache` on every warm worker); as before, how much optimised code it brings varies, and the warm large read that still compiled 0.3 s in the background took 2.9 s against 3.2 s for the two that compiled 2.0 to 2.1 s.
- The page side is slower than on the Vite site, by about 0.1 s: the app waits 30 ms before the diff so the status line can paint (the site's own "compared them in 35 to 45 ms" includes that pause), and the remounted 3D view draws 67 to 89 ms after the rows are in the DOM. The Vite site took 3 to 29 ms to compare and fill the page and 6 to 19 ms to the second frame.

## Before: the Vite site

Measured earlier the same day on the Vite build (`assets/index-D1SEjFQu.js`), with the same machine, browser, method and pairs; raw data in `raw-20261216T032955Z.json`. The reader was then served from `vendor/occt-import-js/` with `cache-control: public, max-age=0, must-revalidate`, so every visit revalidated it.

| Pair | Cold | Warm |
|---|---|---|
| Small | 1.0 s (0.76 to 1.85) | 0.41 s (0.32 to 0.50) |
| Large | 3.97 s (3.78 to 4.01) | 3.26 s (2.95 to 3.85) |
| Jubilee | 10.65 s (10.26 to 11.67) | 8.43 s (7.99 to 10.44) |

Fast 4G:

| Pair | Cold | Warm |
|---|---|---|
| Small | 3.91 s (3.88 to 3.98) | 0.91 s (0.88 to 0.95) |
| Large | 7.66 s (7.52 to 7.90) | 4.47 s (4.15 to 4.75) |

Side by side:
- Warm on Fast 4G is where the change shows: 0.91 s to 0.36 s for the small pair, and 4.47 s to 3.10 s for the large one. The Vite write-up put the revalidation round trips at about 0.5 s on Fast 4G; the rest of the large-pair difference is within how much the STEP read itself moves between runs.
- Warm unthrottled moved little (small 0.41 to 0.35 s, large 3.26 to 3.40 s, Jubilee 8.43 to 8.28 s): at home the revalidations were about 0.1 s, and the new page-side cost is about the same size.
- Cold unthrottled is slower in this set (small 1.0 to 1.6 s, large 3.97 to 4.70 s), mostly before the `.wasm` request, where the slow `occt-import-js.js` fetch sits. Cold Fast 4G, where the throttle sets the pace, is about the same (3.91 to 3.98 s small, 7.66 to 7.42 s large). I would not read the unthrottled cold numbers as the new build being slower until the `.js` fetch time is explained.

## How

Playwright drove system Chrome with a fresh `--user-data-dir` per cold run, deleted after its warm run. Before the page's scripts, the run injected observers only: a capturing click listener on the dialog's Compare button, a subclass of `Worker` that timestamps creation, `postMessage` and the reply, wrappers on `drawElements` and `drawArrays` that record the first WebGL draw after the result is in the DOM, a `MutationObserver` that records when the change rows (`tr[data-i]`) come back after the compare cleared them, then two `requestAnimationFrame`s from there and one from the first draw, and `performance.mark`s to line the trace up with the page clock. After each run it opened the About tab to read the site's own "Read both files in … s and compared them in … ms" line. The site's files and code were not changed. Worker-side steps come from a CDP trace (`devtools.timeline`, `v8.wasm`, `v8`) of the dedicated worker threads; WebAssembly bytes, throughput and cache hits come from Playwright's request timings and sizes for the worker fetches (a response from the HTTP cache has no body bytes on the wire). Throttling was `Network.emulateNetworkConditions`.

## Caveats

- Headless Chrome. It used the real GPU, so I don't expect a headed window to differ much, but I did not measure one.
- "On screen" is the frame after the 3D view's first draw; the compositor presents shortly after that.
- Every reader fetch was a Vercel edge cache hit except in one cold small run (a miss, 0.56 s for the `.wasm` body). A miss at the edge adds the origin fetch to a cold visit.
- Three runs per cell on a home connection: the cold numbers mostly measure the network that minute, and that night the reader's `.js` was slow to arrive for reasons I did not find.
- The comparison against the Vite site is two sets of runs about two and a half hours apart, not interleaved.
- Memory use was not measured.
