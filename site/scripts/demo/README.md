# Social film production

The existing 38-second cut combines interface captures, shaded renders of the designed gantry meshes and an original instrumental score. It is kept for social posts and excluded from the website build. The DoomCube sample is a public revision under GPL-3.0. It shows an earlier interface. New films should capture the current reviewer and frame the same geometry at a consistent scale in both revisions.

## Render

Requires Linux, Node.js 24, Python 3.12, FFmpeg, g++, Chromium and a built site served at http://127.0.0.1:3000/. Install the site's dependencies, run `npm install` in this directory and install `requirements.txt` in a Python environment.

From the repository root, run `bash site/scripts/demo/render.sh`. Set `DATUM_FILM_PYTHON` to the Python environment's executable if needed. `CHROMIUM_PATH` selects Chromium. `DATUM_DEMO_URL` selects the site URL, with its trailing slash. `DATUM_FILM_WORK` overrides the default scratch directory `.data/demo`.

The script writes `cut/datum.mp4` in that directory. Review it before replacing `site/social/review.mp4`. The social asset is not copied into the website build.

## Timing

- 0–4 s introduces the designed gantry revision.
- 4–8 s shows the new 26 mm opening on a carriage plate.
- 8–21 s reviews the shape change, 70 mm move, added guide and removed support.
- 21–32 s checks quantities, hides unchanged parts and copies a view link.
- 32–35 s shows added crossbars in the real DoomCube revision.
- 35–38 s closes with the product and website.

The music uses synthesized instruments. Clicks align to bulk hiding and copying the view link. There is no recorded speech. Instruction labels are part of the picture. Captions are in `site/social/review.vtt`.

## References

Original X clips reviewed through Screen Studio's embedded gallery at https://screen.studio/.

- Pitch, colorful bullet points — https://twitter.com/Pitch/status/1748333973665718392
- Framer, brand menu — https://twitter.com/framer/status/1760308446547853822
- Notion Calendar, recurring availability — https://twitter.com/NotionCalendar/status/1864761763423531350
- Supabase, SQL translation — https://twitter.com/supabase/status/1881805265214820406
- Stripe, settlement settings — https://twitter.com/stripe/status/2001632237390123288

The references informed framing and pacing. Their footage and sound are absent from the Datum video.

## UI regression checks

After building the site, serve `site/out` on port 4173. Run `npm run test:ui` from this directory. The command forwards to `site/scripts/check-review.mjs` and uses the dependencies installed in `site/`. Set `DATUM_UI_URL` for another server and `CHROMIUM_EXECUTABLE_PATH` for an existing Chromium installation. The current checks cover file selection, review decisions, exports, comparison modes, cancellation and responsive bounds.
