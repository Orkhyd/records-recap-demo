import { cpSync, existsSync, mkdirSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import type { BunPlugin } from "bun";

const ROOT = resolve(import.meta.dir, "..");
const OUT = join(ROOT, "dist-demo");
const base = process.env.DEMO_BASE ?? "/";

if (base !== "/") {
  console.error(`demo:build: DEMO_BASE must be "/" (got "${base}")`);
  process.exit(1);
}

const demoAliases: BunPlugin = {
  name: "records-recap-demo-aliases",
  setup(build) {
    build.onResolve({ filter: /^@records-recap\/shared$/ }, () => ({
      path: join(ROOT, "packages/shared/src/index.ts"),
    }));
    build.onResolve({ filter: /^bun:sqlite$/ }, () => ({
      path: join(ROOT, "demo/kit/sqlite.ts"),
    }));
    build.onResolve({ filter: /^\.\/page-access\.ts$/ }, () => ({
      path: join(ROOT, "demo/stubs/page-access.ts"),
    }));
    build.onResolve({ filter: /^node:crypto$/ }, () => ({
      path: join(ROOT, "demo/stubs/node-crypto.ts"),
    }));
    build.onResolve({ filter: /^wxt\/browser$/ }, () => ({
      path: join(ROOT, "demo/stubs/wxt-browser.ts"),
    }));
    build.onResolve({ filter: /\/src\/lib\/settings(?:\.ts)?$/ }, () => ({
      path: join(ROOT, "demo/stubs/settings.ts"),
    }));
    build.onResolve({ filter: /^\.\/style\.css$/ }, (args) => {
      if (args.importer.includes("apps/extension/entrypoints/sidepanel")) {
        return { path: join(ROOT, "demo/stubs/empty.ts") };
      }
      return undefined;
    });
  },
};

rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });

const built = await Bun.build({
  entrypoints: [join(ROOT, "demo/main.ts")],
  outdir: OUT,
  naming: "demo.js",
  target: "browser",
  format: "esm",
  minify: true,
  plugins: [demoAliases],
});

if (!built.success) {
  for (const log of built.logs) console.error(log);
  process.exit(1);
}

cpSync(join(ROOT, "demo/index.html"), join(OUT, "index.html"));
cpSync(join(ROOT, "demo/demo.css"), join(OUT, "demo.css"));
cpSync(join(ROOT, "demo/covers"), join(OUT, "covers"), { recursive: true });
cpSync(join(ROOT, "apps/extension/public/fonts"), join(OUT, "fonts"), { recursive: true });
cpSync(join(ROOT, "apps/extension/entrypoints/sidepanel/style.css"), join(OUT, "sidepanel.css"));

const wasm = join(ROOT, "node_modules/sql.js/dist/sql-wasm.wasm");
if (!existsSync(wasm)) {
  console.error("demo:build: missing sql.js/dist/sql-wasm.wasm, run bun install");
  process.exit(1);
}
cpSync(wasm, join(OUT, "sql-wasm.wasm"));

console.log(`demo:build: ${OUT}`);
