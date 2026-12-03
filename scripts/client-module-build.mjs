import { tmpdir } from "node:os";
import { clientSourceForBundle } from "../src/shared/client-entrypoints.js";

const moduleImports = new Set(["import-statement", "dynamic-import", "require-call", "require-resolve"]);

/** @type {Bun.BunPlugin} */
export const clientBundleReferences = {
  name: "client-bundle-references",
  setup(build) {
    build.onResolve({ filter: /^\// }, ({ path, kind }) => {
      if (!moduleImports.has(kind)) return;
      if (!clientSourceForBundle(path)) throw new Error("Unknown browser bundle reference " + JSON.stringify(path));
      return { path, external: true };
    });
  },
};

if (import.meta.main) {
  const result = await Bun.build({
    entrypoints: ["src/client/composition/app.js"],
    target: "browser",
    outdir: tmpdir(),
    naming: "panda-force-app-check.js",
    plugins: [clientBundleReferences],
  });
  if (!result.success) throw new AggregateError(result.logs, "Browser application build check failed");
}
