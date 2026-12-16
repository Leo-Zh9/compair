# In-browser comparison timing (`upload-timing/`)

How long "compare your own files" takes on the live demo, https://datum-diff.vercel.app/, measured from outside the page. Nothing is uploaded: the files are read in the browser, so the time is the STEP reader and the comparison, not a transfer. Raw numbers, every run and the scripts that took them are in `raw-20261216T032955Z.json`. To run them again, save `run.mjs` and `batch.sh` from its `method_sources` into `timing/` at the repo root and start `batch.sh` from the root.

Setup: Apple M5, macOS 26.6, Google Chrome 158.0.8127.108 in new headless mode (WebGL on ANGLE Metal, the real GPU), driven by playwright-core 1.66.0, viewport 1440x900. The site was the Vite build deployed at the time (`assets/index-D1SEjFQu.js`). Network: my home connection, which moved the 3.08 MB WebAssembly body at 13 to 89 Mbps across the cold runs (median 53 Mbps, median 470 ms for the body).

## What I timed

From the click on "Compare in this browser", with both files already set on the two file inputs, to the second animation frame after the change table and the 3D scene are in the page. Picking the files and loading the page are not included: each run waited for the page and its default sample to finish before setting the files.

- Cold: a brand-new Chrome profile, so the reader (`occt-import-js.js` and the 7.6 MB `.wasm`, 3.08 MB with Brotli) is downloaded.
- Warm: the same profile, Chrome relaunched right after its cold run, so the reader comes from the HTTP cache and V8's compiled-code cache.

Three runs per cell, each with its own profile. Totals come from runs without tracing; the breakdown comes from a second set of runs with a Chrome trace, which adds 12 to 18% to the large pair's total.

## Time to first result

| Pair | Cold (first visit) | Warm (repeat visit) |
|---|---|---|
| Small: `c13_combined`, 101 KB + 108 KB | 1.0 s (0.76 to 1.85) | 0.41 s (0.32 to 0.50) |
| Large: Stealthburner, 6.4 MB + 6.4 MB | 3.97 s (3.78 to 4.01) | 3.26 s (2.95 to 3.85) |
| Jubilee, 15.1 MB + 15.2 MB | 10.65 s (10.26 to 11.67) | 8.43 s (7.99 to 10.44) |

Median, with the range of three runs. The slow small cold run (1.85 s) is the one where my connection gave the reader 18 Mbps (1.4 s for the body).

With network throttling, Fast 4G as DevTools defines it (9 Mbps × 0.9 down, 1.5 Mbps × 0.9 up, 60 ms × 2.75 latency, so 8.1 Mbps, 1.35 Mbps, 165 ms), set through CDP after the page had loaded and confirmed to apply to the worker fetches (the body came in at 8.1 Mbps):

| Pair | Cold | Warm |
|---|---|---|
| Small | 3.91 s (3.88 to 3.98) | 0.91 s (0.88 to 0.95) |
| Large | 7.66 s (7.52 to 7.90) | 4.47 s (4.15 to 4.75) |

## Where the time goes

Each file gets its own worker and the two run in parallel, so the time is the slower file, not the sum: the two workers finished within 12 ms of each other on the small and large pairs (276 ms on the Jubilee cold run). Medians of the traced runs, in ms; the steps run one after another inside each worker:

| Step | Small cold | Small warm | Large cold | Large warm | Jubilee cold | Jubilee warm |
|---|---|---|---|---|---|---|
| Click to the worker asking for the `.wasm` (start the worker, read the file into memory, fetch `parse-worker.js` and `occt-import-js.js`) | 119 | 96 | 165 | 87 | 437 | 124 |
| Fetch the `.wasm` (cold: download with streaming compile; warm: cache plus a revalidation) | 431 | 96 | 348 | 101 | 605 | 117 |
| Instantiate | 1 | 1 | 1 | 1 | 1 | 1 |
| Read the STEP file (`ReadStepFile` and conversion to typed arrays, slower worker) | 226 | 130 | 4,072 | 3,485 | 9,723 | 8,868 |
| of which compiling WebAssembly functions on first call | 72 | 0 | 44 | 19 | 7 | 6 |
| Compare and fill the page (main thread; the comparison alone, by the site's own timer, is 4, 4, 9, 9, 12, 13) | 3 | 3 | 19 | 18 | 29 | 28 |
| First two frames | 19 | 14 | 7 | 7 | 6 | 6 |
| Total (traced) | 879 | 345 | 4,689 | 3,664 | 10,813 | 9,122 |

The Jubilee columns are one traced run each.

What that says:
- For small files the time is the reader: on a first visit, downloading it is about half the total; after that the whole thing is under half a second.
- For real assemblies the time is Open CASCADE reading the STEP file. Everything else together is about 0.6 s on the large pair and 1.1 s on Jubilee (where reading 15 MB into memory and starting the worker took longer); the read is 4 s for a 6.4 MB file and 9 to 10 s for a 15 MB file on this machine. It is single-threaded per file and CPU-bound, so a slower laptop or a phone will scale it up.
- A repeat visit also reads faster (large: 3.5 s against 4.1 s). On a cold visit V8 starts the module on its baseline compiler and optimises it in the background while the read runs (2.8 to 3.1 s of background compile CPU on the large pair). On every warm run the trace shows the module coming from V8's code cache (`wasm.GetNativeModuleFromCache`), but how much optimised code it brought varied: the fastest warm large read (3.0 s) had 0.27 s of background compiling, the two that still compiled 2.4 s read in 3.5 and 3.7 s. That is most of the warm range.
- The reader is downloaded once even though both workers ask for it at the same moment: the second request waits on the first and is answered from the cache after a 304.
- Every visit revalidates `parse-worker.js`, `occt-import-js.js` and the `.wasm` from each worker, because Vercel serves them with `cache-control: public, max-age=0, must-revalidate`. At home that is about 0.1 s; on Fast 4G it is about 0.5 s, half of the 0.9 s warm small result. Fingerprinted file names with a long `max-age` would remove those round trips.
- The comparison itself is 4 to 13 ms, and drawing is under 25 ms.

## How

Playwright drove system Chrome with a fresh `--user-data-dir` per cold run. Before the page's scripts, the run injected observers only: a capturing click listener on the Compare button, a subclass of `Worker` that timestamps creation, `postMessage` and the reply, a `MutationObserver` on the result notes that records when the site's "Read both files in … s" line appears (after the synchronous render, with the change table and scene set up) and then two `requestAnimationFrame`s, and three `performance.mark`s to line the trace up with the page clock. The site's files and code were not changed. Worker-side steps come from a CDP trace (`devtools.timeline`, `v8.wasm`, `v8`) of the dedicated worker threads; WebAssembly bytes and throughput come from Playwright's request timings for the worker fetches. Throttling was `Network.emulateNetworkConditions`.

## Caveats

- Headless Chrome. It used the real GPU, and drawing is a few ms, so I don't expect a headed window to differ much, but I did not measure one.
- "On screen" is the second animation frame after the result is in the DOM; the compositor presents shortly after that.
- Every `.wasm` fetch was a Vercel edge cache hit. A miss at the edge would add the origin fetch to a cold visit.
- Three runs per cell on a home connection: the cold small numbers mostly measure the network that minute.
- The repository's `site/` is being rebuilt; these numbers are for the build that was deployed, not for that work.
- Memory use was not measured.
