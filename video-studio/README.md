# Video Studio

A local web app for generating video with Higgsfield's **Wan 3.0 Prime** text-to-video model (`alibaba/wan-3.0-prime/text-to-video`). Write a prompt, pick length, aspect ratio, resolution and sound, and hit Generate. Jobs run in the background, and every finished video is downloaded to `outputs/` so it never depends on a CDN link that might expire.

It's self-contained: plain Node (20.8+, 22 LTS recommended), no `npm install`, no build step. It has nothing to do with the XTAL app around it and is excluded from its deploys.

## Run it

```bash
cd video-studio
npm start
```

That opens `http://127.0.0.1:5150`. On first run the app asks for your Higgsfield API key (`KEY_ID:KEY_SECRET`). It's written to `video-studio/.env` with owner-only permissions and only ever sent to `api.higgsfield.ai`. You can also put it there yourself; see `.env.example`.

To try the UI without a key or credits:

```bash
npm run demo
```

Demo mode fakes the Higgsfield queue with a placeholder clip. Put `[fail]`, `[nsfw]`, `[credits]` or `[slow]` in a prompt to see those states. Demo history and files are kept separately (`data/demo`, `outputs/demo`).

| Command | What it does |
| --- | --- |
| `npm start` | Run and open the browser |
| `npm run demo` | Same, in demo mode |
| `npm run dev` | Run with auto-restart on file changes |
| `npm test` | Run the tests (no network needed) |

Port 5150 is the default. If it's busy the next free port is used, unless you pinned one with `PORT=...` or `--port`.

## What it does

- Every documented parameter: prompt, duration (2 to 30 s), resolution (480p, 720p, 1080p), aspect ratio (auto, 16:9, 4:3, 1:1, 3:4, 9:16), sound, deep thinking and seed.
- Several jobs at once. The server polls Higgsfield, not your browser, so you can close the tab. Jobs still running when you stop the server pick up again next time.
- Live status in the page via Server-Sent Events, with elapsed time on every running job.
- Saved videos stream locally with seeking, and download with a filename made from the prompt.
- Reuse the settings of any past generation, generate it again, copy its prompt, cancel or delete it.
- Failures come back readable: bad key, no credits, rate limits, validation errors and content-filter blocks each say what happened.
- Saving a finished video retries with backoff until it works, and there's a manual retry in the viewer. If you delete a saved file from `outputs/` by hand, it's downloaded again while the Higgsfield link still works.
- Only `Ctrl/⌘+Enter` and the Generate button start a generation, never a stray Enter in a field, and holding the shortcut doesn't repeat.

## Files

```
server.mjs          HTTP server, routes, startup
lib/model.mjs       Wan 3.0 Prime parameter schema + validation
lib/higgsfield.mjs  Higgsfield queue client (submit, status, cancel, download)
lib/jobs.mjs        Job history, background polling, saving videos to disk
lib/mock.mjs        Demo-mode stand-in for Higgsfield
lib/http.mjs        Static files, Range requests, JSON helpers
lib/env.mjs         .env reading and writing
public/             The page (HTML, CSS, JS)
data/jobs.json      Your history (git-ignored)
outputs/            Your videos (git-ignored)
```

## Security

The server binds to `127.0.0.1` only. It refuses requests whose `Host` isn't localhost (DNS rebinding), and every request that changes something must come from the page itself (custom header plus an `Origin` check), so another website you have open can't spend your credits. The key is never sent to the browser, and it's only sent to `https://*.higgsfield.ai`, even if an API response points somewhere else. It's also scrubbed from any error text before that text is logged, saved or shown. Removing the key from the app deletes it from `.env` under every name the app reads (`HF_KEY`, `HF_CREDENTIALS`, `HF_API_KEY`/`HF_API_SECRET`). A key set in your shell environment always wins at startup; the app tells you when that's the case.

## Troubleshooting

- **"Video Studio is already running with this data folder"**: a second copy would overwrite the first one's history, so it refuses to start. `npm start` opens the running one instead. If nothing is running (say, after a crash), delete `data/studio.lock`.
- **"Lost the connection to Higgsfield while submitting… may still have been queued"**: the request may have reached Higgsfield before the connection dropped. Check your Higgsfield history before you generate again, or you could pay twice.
- **Behind a corporate proxy**: Node's built-in `fetch` ignores `HTTPS_PROXY` unless you opt in. On Node 22.21+ or 24, run `NODE_USE_ENV_PROXY=1 npm start`.
- **A job stuck as "Generating" forever**: try Cancel job first. If Higgsfield never resolves it, Delete removes it from your history (it warns you that Higgsfield may still charge for it).

## Assumptions to check

Higgsfield's API docs weren't reachable when this was built, so a few details follow the model page and common queue conventions:

- Status and cancel use the `status_url` and `cancel_url` returned on submit. If they're missing, the app falls back to `https://api.higgsfield.ai/requests/{request_id}/status` and `/cancel` (POST).
- Cancelling may only work while a job is still queued. If Higgsfield refuses, the app shows its reason.

If the first real generation fails in a way that points at either of these, the fix belongs in `lib/higgsfield.mjs`.
