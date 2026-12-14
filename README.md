# Records Recap

A personal music companion that detects completed full-album listens from Last.fm / ListenBrainz, sends 1-tap Telegram rating nudges on RateYourMusic's 10-step scale (`0.5★`–`5.0★`), and docks a WXT Firefox/Chrome sidepanel to batch-sync ratings and append 2026 releases to an RYM Listener's Diary. Live demo: https://records-recap-demo.orkhyd.com

## What it does

- **Full-album detection**: strips `(Deluxe Edition)`, `(Remastered)`, and `[Expanded Edition]` tag noise and queues completed listens for rating.
- **10-step RYM ratings & listen list**: rate albums in the sidepanel or from Telegram, snooze unsure albums to your listen / re-listen list, or pull unheard picks from RYM's All-Time and 2026 Top 100 charts (`/top`, `/2026`).
- **Assisted RYM batch sync**: highlight and apply stars on RateYourMusic release pages without scraping or anti-bot friction.
- **Append-only 2026 Listener's Diary**: groups 2026 non-single listens by date with `Month Day` dividers and optional day blurbs.

## How the demo works

The demo runs entirely in your browser. The real Hono API (`apps/server/src/api/app.ts`) and SQLite repository run on SQLite WASM (`sql.js`) alongside the real WXT sidepanel UI, paired with a simulated RateYourMusic tab and an interactive Telegram bot preview. Trigger simulated Last.fm scrobbles, rate from Telegram or the sidepanel, apply stars on the simulated RYM release page, and append 2026 entries to the diary. Everything stays on your device, and the Reset button in the banner restores the starting data.

## Run locally

```
bun install
bun run demo:build     # static demo in dist-demo/
```

Serve `dist-demo/` with any static server.

## License

MIT, see `LICENSE`.
