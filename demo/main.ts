import { createDemoBackend, prepareDemoDb } from "./backend.ts";
import { createDbStore, startDemo } from "./kit/index.ts";
import { mountDemoStage } from "./stage.ts";
import { connectDemoBrowserBridge } from "./stubs/wxt-browser.ts";

const STORAGE_KEY = "records-recap-demo:db:v2";

let stageHandle: ReturnType<typeof mountDemoStage> | null = null;

const runtime = await startDemo({
  storageKey: STORAGE_KEY,
  banner: {
    appName: "Records Recap",
    tagline: "Track full albums, rate in Telegram and sync to RateYourMusic.",
    accent: "#df4926",
    tone: "light",
    repoUrl: "https://github.com/Orkhyd/records-recap-demo",
    tips: [
      "Finish the last track in the simulated player to get a Telegram nudge.",
      "Tap a score from 0.5★ to 5.0★ or save the album for another listen.",
      "Pick a rated album in the queue, apply its stars on RateYourMusic and add 2026 releases to the Listener’s Diary.",
      "Open Music to try the weekly Recommended mix and save picks from the RYM Top 100.",
    ],
  },
  reload: () => {
    try {
      for (const key of ["settings", "finishedToday"])
        localStorage.removeItem(`records-recap-demo:ext:${key}`);
    } finally {
      location.reload();
    }
  },
  wasmUrl: "/sql-wasm.wasm",
  prepare: prepareDemoDb,
  createHandler: (db) => {
    const backend = createDemoBackend(db, {
      origin: location.origin,
      onAlbumDetected: (detected) => stageHandle?.notifyDetected(detected),
    });
    return backend.handler;
  },
});

const { repo } = createDemoBackend(runtime.db, { origin: location.origin });
const store = createDbStore(STORAGE_KEY);
const stageEl = document.getElementById("demo-stage");

if (stageEl) {
  stageHandle = mountDemoStage(stageEl, repo, {
    refreshSidepanel: () => {
      window.dispatchEvent(new Event("focus"));
    },
    onPersist: () => {
      store.save(runtime.db.serialize());
    },
  });
  connectDemoBrowserBridge(stageHandle.bridge);
}

await import("../apps/extension/entrypoints/sidepanel/main.ts");
