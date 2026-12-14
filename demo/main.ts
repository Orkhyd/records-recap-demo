import { createDemoBackend, prepareDemoDb } from "./backend.ts";
import { createDbStore, startDemo } from "./kit/index.ts";
import { mountDemoStage } from "./stage.ts";
import { connectDemoBrowserBridge } from "./stubs/wxt-browser.ts";

const STORAGE_KEY = "records-recap-demo:db:v1";

let stageHandle: ReturnType<typeof mountDemoStage> | null = null;

const runtime = await startDemo({
  storageKey: STORAGE_KEY,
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
      document.getElementById("refresh")?.click();
    },
    onPersist: () => {
      store.save(runtime.db.serialize());
    },
  });
  connectDemoBrowserBridge(stageHandle.bridge);
}

await import("../apps/extension/entrypoints/sidepanel/main.ts");
