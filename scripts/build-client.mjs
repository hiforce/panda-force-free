import { CLIENT_ENTRYPOINTS, CLIENT_SHARED_RUNTIMES } from "../src/shared/client-entrypoints.js";
import { syncCatalogModules } from "./i18n/catalog-modules.mjs";
import { mkdirSync, readFileSync, writeFileSync, readdirSync, rmSync } from "node:fs";
import { resolve } from "node:path";
import { gzipSync } from "node:zlib";
import { createHash } from "node:crypto";
import { SUPPORTED_LOCALES } from "../src/shared/i18n/locale-policy.js";
import { assertPublishedCatalogs } from "./i18n/published-catalogs.mjs";
import { clientBundleReferences } from "./client-module-build.mjs";
import { clientStyles } from "./client-styles.mjs";

const budgetOnly = process.argv.includes("--check-budget");
if (!budgetOnly) {
  clientStyles(true);

  rmSync("dist/cdn-public", { recursive: true, force: true });
  syncCatalogModules();
  assertPublishedCatalogs();
  const gadgetStyles = [
    "src/client/gadget/style.css",
    ...Array.from(new Bun.Glob("**/*.css").scanSync({ cwd: "src/gadget/system" }))
      .sort()
      .map((path) => "src/gadget/system/" + path),
  ];
  writeFileSync("public/gadget.css", gadgetStyles.map((path) => readFileSync(path, "utf8")).join("\n"));
}
const revision = createHash("sha256");
mkdirSync("public/locales", { recursive: true });
for (const locale of SUPPORTED_LOCALES) {
  const directory = `src/shared/i18n/locales/${locale.code}`;
  const messages = Object.fromEntries(
    readdirSync(directory)
      .filter((name) => name.endsWith(".json"))
      .sort()
      .map((name) => [name.slice(0, -5), JSON.parse(readFileSync(directory + "/" + name, "utf8"))]),
  );
  const bytes = JSON.stringify(messages);
  revision.update(bytes);
  if (!budgetOnly) writeFileSync(`public/locales/${locale.code}.json`, bytes);
}
const localeVersion = revision.digest("hex").slice(0, 16);
const options = {
  target: "browser",
  minify: true,
  define: { PANDA_LOCALE_VERSION: JSON.stringify(localeVersion) },
};
const runtimeOutputs = new Map(
  Object.entries(CLIENT_SHARED_RUNTIMES).map(([source, output]) => [
    resolve("src/client", source.replace(/\.ts$/, ".js")),
    output,
  ]),
);
// The browser i18n facade already exports this predicate and owns the fallback catalog.
runtimeOutputs.set(resolve("src/shared/i18n/message-id.js"), "i18n.js");
const sharedRuntime = (entryOutput) => ({
  name: "shared-browser-runtimes",
  setup(build) {
    build.onResolve({ filter: /(?:i18n\/index|i18n\/message-id|http-client)\.[jt]s$/ }, (args) => {
      const output = runtimeOutputs.get(resolve(args.resolveDir, args.path).replace(/\.ts$/, ".js"));
      if (output && output !== entryOutput)
        return { path: "/" + output + (output === "i18n.js" ? "?v=" + localeVersion : ""), external: true };
    });
  },
});
for (const [entry, output] of Object.entries(CLIENT_ENTRYPOINTS)) {
  const limit = output === "app.bundle.js" ? 400000 : output === "auth-bootstrap.js" ? 35000 : 0;
  if (budgetOnly && !limit) continue;
  const result = await Bun.build({
    ...options,
    entrypoints: ["src/client/" + entry],
    ...(budgetOnly ? {} : { outdir: "public" }),
    naming: output,
    plugins: [
      clientBundleReferences,
      sharedRuntime(output),
      {
        name: "browser-core-boundary",
        setup(build) {
          build.onLoad({ filter: /[\\/]ai-(?:core|twin)[\\/]/ }, ({ path }) => {
            const file = path.replaceAll("\\", "/");
            if (
              !/\/src\/ai-core\/(?:browser|attachments\/(?:input|upload)|context\/budget|conversation\/(?:events|timeline)|internal\/utf8)\.ts$/.test(
                file,
              )
            )
              throw Error("Non-browser AI dependency: " + file);
            return undefined;
          });
        },
      },
    ],
  });
  if (!result.success) throw new AggregateError(result.logs, "Client build failed: " + entry);
  if (limit) {
    const bytes = gzipSync(await result.outputs[0].arrayBuffer(), { level: 9 }).length;
    console.log(output, bytes, "bytes gzip");
    if (bytes >= limit) throw Error(output + " exceeds gzip budget of " + limit + " bytes");
  }
}

if (!budgetOnly && process.env.PANDA_FORCE_CDN_BASE_URL) {
  const { buildCdn } = await import("./cdn/build.mjs");
  await buildCdn();
}

// Local deployments have no CDN manifest. Hash child modules before their parents.
if (!budgetOnly && !process.env.PANDA_FORCE_CDN_BASE_URL) {
  const outputs = new Set(Object.values(CLIENT_ENTRYPOINTS).filter((name) => name.endsWith(".bundle.js")));
  const versions = new Map(),
    pending = new Set();
  /** @param {string} name @returns {string} */
  function version(name) {
    if (versions.has(name)) return versions.get(name);
    if (pending.has(name)) throw Error("Circular browser import " + name);
    pending.add(name);
    const file = resolve("public", name);
    const source = readFileSync(file, "utf8");
    const body = source
      .replace(
        /(\bimport\s*\(\s*["']\/)([\w.-]+\.bundle\.js)(\?retry=\d+)?(?=["'])/g,
        (original, prefix, child, retry) =>
          outputs.has(child) ? prefix + child + "?v=" + version(child) + (retry ? "&" + retry.slice(1) : "") : original,
      )
      .replace(/(["'])\/vendor\/(katex\/katex\.min\.css|xterm\/xterm\.css)\1/g, (original, quote, asset) => {
        const path = asset.startsWith("katex/") ? "katex/dist/katex.min.css" : "@xterm/xterm/css/xterm.css";
        return (
          quote +
          "/vendor/" +
          asset +
          "?v=" +
          createHash("sha256")
            .update(readFileSync(resolve("node_modules", path)))
            .digest("hex") +
          quote
        );
      });
    if (body !== source) writeFileSync(file, body);
    const digest = createHash("sha256").update(body).digest("hex");
    versions.set(name, digest);
    pending.delete(name);
    return digest;
  }
  for (const name of outputs) version(name);
}
