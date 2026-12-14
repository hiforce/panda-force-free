import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { sourceIdentity } from "../verification/source.js";
import { dependencyProfile } from "./dependencies.mjs";
import { existsSync } from "node:fs";
import { inputDigest } from "./creative-tools.mjs";

/** Application packaging and explicitly requested regression proofs have separate outcomes. */
const expected = JSON.parse(readFileSync("scripts/build/base-images.json", "utf8"));
if (dependencyProfile(process.cwd()) !== expected.inputsSha256)
  throw new Error("Dependency profile changed; publish and select matching build/runtime bases before packaging.");
if (
  expected.mediaRecipeSha256 &&
  createHash("sha256").update(readFileSync("scripts/build/Dockerfile.media-bases")).digest("hex") !==
    expected.mediaRecipeSha256
)
  throw new Error("Media base recipe changed; publish and select matching bases before packaging.");
for (const [path, key] of [
  ["scripts/build/Dockerfile.engine-bases", "engineRecipeSha256"],
  ["scripts/build/Dockerfile.harness-refresh", "harnessRefreshRecipeSha256"],
  ["scripts/build/claude-tools/runtime.lock.json", "claudeSetupLockSha256"],
  ["scripts/build/harness-engines.lock.json", "engineLockSha256"],
] as const) {
  if (expected[key] && createHash("sha256").update(readFileSync(path)).digest("hex") !== expected[key])
    throw new Error("Harness engine inputs changed; rebuild and select matching bases before packaging.");
}
if (
  expected.engineLockSha256 &&
  process.env.PANDA_FORCE_BUILD_BASE &&
  createHash("sha256").update(readFileSync("/opt/panda-harness/engines.json")).digest("hex") !==
    expected.engineLockSha256
)
  throw new Error("Build base Harness versions do not match the reviewed lock.");
const profile = process.env.PANDA_FORCE_VERIFICATION_PROFILE || "none";
const creativeInputs = "/opt/panda-creative/inputs";
const creativeToolchain = existsSync(creativeInputs)
  ? { platform: "rocky9", inputsSha256: inputDigest("scripts/build/creative-tools") }
  : undefined;
if (creativeToolchain && creativeToolchain.inputsSha256 !== inputDigest(creativeInputs))
  throw new Error("Creative toolchain inputs changed; rebuild both Rocky bases before packaging.");
const claudeLock = "/opt/panda-claude/runtime.lock.json";
const claudeRuntimeLockSha256 = existsSync(claudeLock)
  ? createHash("sha256").update(readFileSync(claudeLock)).digest("hex")
  : undefined;
if (
  claudeRuntimeLockSha256 &&
  claudeRuntimeLockSha256 !==
    createHash("sha256").update(readFileSync("scripts/build/claude-tools/runtime.lock.json")).digest("hex")
)
  throw new Error("Build base Claude runtime differs from the reviewed lock.");
const minimaxLock = "/opt/panda-minimax-code/package-lock.json";
const minimaxRuntimeLockSha256 = existsSync(minimaxLock)
  ? createHash("sha256").update(readFileSync(minimaxLock)).digest("hex")
  : undefined;
if (
  minimaxRuntimeLockSha256 &&
  minimaxRuntimeLockSha256 !==
    createHash("sha256").update(readFileSync("scripts/build/minimax-tools/package-lock.json")).digest("hex")
)
  throw new Error("Build base MiniMax Code runtime differs from the reviewed lock.");
if (
  expected.qwenRecipeSha256 &&
  createHash("sha256").update(readFileSync("scripts/build/Dockerfile.qwen-bases")).digest("hex") !==
    expected.qwenRecipeSha256
)
  throw new Error("Qwen Code base recipe changed; publish and select matching bases before packaging.");
const qwenLock = "/opt/panda-qwen/package-lock.json";
const qwenRuntimeLockSha256 = existsSync(qwenLock)
  ? createHash("sha256").update(readFileSync(qwenLock)).digest("hex")
  : undefined;
if (
  qwenRuntimeLockSha256 &&
  qwenRuntimeLockSha256 !==
    createHash("sha256").update(readFileSync("scripts/build/qwen-tools/package-lock.json")).digest("hex")
)
  throw new Error("Build base Qwen Code runtime differs from the reviewed lock.");
// Validate the maintained source inputs and the actual installed optional environment manager.
if (
  expected.condaRecipeSha256 &&
  createHash("sha256").update(readFileSync("scripts/build/Dockerfile.conda-bases")).digest("hex") !==
    expected.condaRecipeSha256
)
  throw new Error("Conda base recipe changed; publish and select matching bases before packaging.");
if (
  expected.condaLockSha256 &&
  createHash("sha256").update(readFileSync("scripts/build/conda-runtime.lock.json")).digest("hex") !==
    expected.condaLockSha256
)
  throw new Error("Conda runtime lock changed; publish and select matching bases before packaging.");
const condaLock = "/opt/panda-conda/runtime.lock.json";
const condaRuntimeLockSha256 = existsSync(condaLock)
  ? createHash("sha256").update(readFileSync(condaLock)).digest("hex")
  : undefined;
const selectedDefaultBase =
  process.env.PANDA_FORCE_BUILD_BASE?.endsWith("@" + expected.buildBase.split("@").at(-1)) === true;
if (
  expected.condaLockSha256 &&
  (selectedDefaultBase || condaRuntimeLockSha256) &&
  condaRuntimeLockSha256 !== expected.condaLockSha256
)
  throw new Error("Build base Conda runtime differs from the reviewed lock.");
if (!["none", "full", "brand", "cdn"].includes(profile)) throw new Error("Unknown verification profile: " + profile);
rmSync(".build-info", { recursive: true, force: true });
const source = sourceIdentity();
const command = profile === "none" ? ["run", "build:client"] : ["run", "release:proof"];
const child = Bun.spawn([process.execPath, ...command], { stdout: "inherit", stderr: "inherit" });
if ((await child.exited) !== 0) throw new Error("Application build failed");
if (sourceIdentity().sha256 !== source.sha256) throw new Error("Source changed during application packaging");
mkdirSync(".build-info", { recursive: true });
if (profile !== "none") {
  const proof = JSON.parse(readFileSync(".build-proof/verification.json", "utf8"));
  if (proof.source.sha256 !== source.sha256 || !proof.verification.passed || proof.verificationProfile !== profile)
    throw new Error("Requested verification did not produce a matching source proof");
  writeFileSync(".build-info/verification.json", JSON.stringify(proof, null, 2) + "\n");
}
writeFileSync(
  ".build-info/build-info.json",
  JSON.stringify(
    {
      schema: 1,
      mode: "application-fast",
      builtAt: new Date().toISOString(),
      source,
      bases: {
        ...expected,
        buildBase: process.env.PANDA_FORCE_BUILD_BASE || expected.buildBase,
        runtimeBase: process.env.PANDA_FORCE_RUNTIME_BASE || expected.runtimeBase,
        ...(creativeToolchain ? { creativeToolchain } : {}),
        ...(claudeRuntimeLockSha256 ? { claudeRuntimeLockSha256 } : {}),
        ...(minimaxRuntimeLockSha256 ? { minimaxRuntimeLockSha256 } : {}),
        ...(qwenRuntimeLockSha256 ? { qwenRuntimeLockSha256 } : {}),
        ...(condaRuntimeLockSha256 ? { condaRuntimeLockSha256 } : {}),
      },
      verification:
        profile === "none"
          ? { status: "not-run", manualCommand: "bun run release:proof" }
          : { status: "passed", profile, fullVerification: profile === "full" },
    },
    null,
    2,
  ) + "\n",
);
console.log("Application build source: " + source.sha256);
console.log(
  profile === "none"
    ? "Application packaging complete; regression tests run separately."
    : "Requested verification profile passed: " + profile,
);
