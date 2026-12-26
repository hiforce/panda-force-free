import { readFileSync, readdirSync } from "node:fs";
import { createHash } from "node:crypto";
import { resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseAllDocuments, parse } from "yaml";
import { inputDigest } from "../build/creative-tools.mjs";
import { checkCiDockerfiles } from "../build/ci-dockerfile.mjs";

/** Keep released installation selectors coherent before users pull or build them. */
export function checkInstallation(root = process.cwd()) {
  const text = (path) => readFileSync(resolve(root, path), "utf8");
  const json = (path) => JSON.parse(text(path));
  const {
    version,
    installationVersion = version,
    installationBranch = "main",
  } = json("release/community/edition.json");
  const image = `hiforceai/panda-force:${installationVersion}`;
  const installClone = `git clone --branch ${installationBranch} --depth 1 https://github.com/hiforce/panda-force-free.git`;
  const bases = json("scripts/build/base-images.json");
  const require = (value, message) => {
    if (!value) throw Error(message);
  };
  require(json("package.json").version === version, "Application and community versions differ");
  require(/^\d+\.\d+\.\d+$/.test(installationVersion), "Invalid published installation version");
  require(["main", "develop"].includes(installationBranch), "Invalid installation branch");
  require(bases.defaultProfile === "rocky9-creative", "Release must select the reviewed creative profile");
  require(bases.creativeInputsSha256 ===
    inputDigest(resolve(root, "scripts/build/creative-tools")), "Creative inputs differ from the release bases");
  const condaLockPath = "scripts/build/conda-runtime.lock.json";
  const conda = json(condaLockPath);
  require(conda.distribution === "Miniforge3" &&
    conda.platform === "linux/amd64" &&
    conda.release === bases.condaRelease &&
    conda.condaVersion === bases.condaVersion &&
    /^[a-f0-9]{64}$/.test(conda.installer.sha256) &&
    createHash("sha256").update(text(condaLockPath)).digest("hex") === bases.condaLockSha256 &&
    createHash("sha256").update(text("scripts/build/Dockerfile.conda-bases")).digest("hex") ===
      bases.condaRecipeSha256, "Conda lock or recipe differs from base metadata");
  for (const kind of ["build", "runtime"])
    require(new RegExp(`^hiforceai/panda-force-${kind}-base@sha256:[a-f0-9]{64}$`).test(
      bases[kind + "Base"],
    ), "Public base must use an immutable digest");
  checkCiDockerfiles(root);
  for (const path of [
    "Dockerfile",
    "release/community/Dockerfile",
    "Dockerfile.ci",
    "release/community/Dockerfile.ci",
  ]) {
    for (const [argument, key] of [
      ["BUILD_BASE", "buildBase"],
      ["RUNTIME_BASE", "runtimeBase"],
    ])
      require(text(path).split("\n").includes(`ARG ${argument}=${bases[key]}`), `${path}: mismatched ${argument}`);
  }
  for (const path of ["docker-compose.build.yml", "release/community/docker-compose.build.yml"]) {
    const args = parse(text(path)).services["panda-force"].build.args;
    for (const [argument, key] of [
      ["BUILD_BASE", "buildBase"],
      ["RUNTIME_BASE", "runtimeBase"],
    ])
      require(args[argument] === `\${PANDA_FORCE_${argument}:-${bases[key]}}`, `${path}: mismatched ${argument}`);
  }
  const compose = parse(text("release/community/docker-compose.yml"));
  require(compose.services["panda-force"].image ===
    `\${PANDA_FORCE_IMAGE:-${image}}`, "Compose application version differs");
  for (const path of ["docker-compose.yml", "release/community/docker-compose.yml"])
    require(parse(text(path)).services["panda-force"].shm_size ===
      "${PANDA_FORCE_SHM_SIZE:-8g}", `${path}: must default to an overridable 8 GiB shared-memory mount`);
  const grok = parse(text("deploy/harness/docker-compose.grok.yml"));
  require(!grok.services["panda-force"].image, "Grok overlay must inherit the selected application image");
  for (const name of ["grok-auth", "grok-auth-socket-init"])
    require(grok.services[name].image ===
      `\${PANDA_FORCE_HARNESS_IMAGE:-\${PANDA_FORCE_IMAGE:-${image}}}`, `${name}: mismatched release image`);
  require(grok.services["panda-force"].depends_on["grok-auth"].condition ===
    "service_healthy", "Application must wait for the account socket");
  const profiles = JSON.parse(grok.services["panda-force"].environment.PANDA_FORCE_HARNESS_PROFILES);
  require(profiles[0].credentialSocket ===
    grok.services["grok-auth"].environment.PANDA_FORCE_GROK_AUTH_SOCKET, "Grok socket paths differ");
  const zcode = parse(text("deploy/harness/docker-compose.zcode.yml")).services["panda-force"];
  const zcodeProfile = JSON.parse(zcode.environment.PANDA_FORCE_ZCODE_HARNESS_PROFILES)[0];
  const provider = json("deploy/harness/zcode-provider.example.json").config.providerConfigRules.providerRules[0];
  require(!zcode.image, "ZCode overlay must inherit the selected application image");
  require(zcode.volumes.some(
    (volume) =>
      volume.target === zcodeProfile.providerConfig &&
      volume.read_only === true &&
      volume.bind?.create_host_path === false,
  ), "ZCode provider must use a read-only private file mount");
  require(provider.providerId === zcodeProfile.providerId &&
    provider.config.personalModelIds.includes(zcodeProfile.model) &&
    provider.config.access.apiKey === "", "ZCode example must match the profile and omit credentials");
  const named = parse(text("deploy/harness/docker-compose.zcode-multiple.example.yml")).services["panda-force"];
  const namedProfiles = JSON.parse(named.environment.PANDA_FORCE_ZCODE_HARNESS_PROFILES);
  require(namedProfiles.length === 2 &&
    new Set(namedProfiles.map((profile) => profile.id)).size === 2 &&
    namedProfiles[0].id === zcodeProfile.id &&
    namedProfiles[0].providerConfig === zcodeProfile.providerConfig &&
    namedProfiles[1].providerConfig !== zcodeProfile.providerConfig &&
    named.volumes.some(
      (volume) =>
        volume.target === namedProfiles[1].providerConfig &&
        volume.read_only === true &&
        volume.bind?.create_host_path === false,
    ), "Second ZCode profile must have a distinct ID and private provider file");
  const antigravity = parse(text("deploy/harness/docker-compose.antigravity.yml")).services["panda-force"];
  const [googleProfile] = JSON.parse(antigravity.environment.PANDA_FORCE_ANTIGRAVITY_HARNESS_PROFILES);
  require(!antigravity.image &&
    antigravity.volumes.some(
      (volume) =>
        volume.target === googleProfile.accountHome &&
        volume.read_only !== true &&
        volume.bind?.create_host_path === false,
    ), "Antigravity must inherit the operator image and use a dedicated writable account mount");
  const googleLock = json("scripts/build/antigravity-runtime.lock.json");
  require(googleLock.platform === bases.platform &&
    /^[a-f0-9]{128}$/.test(googleLock.sha512) &&
    googleLock.url.startsWith(
      "https://storage.googleapis.com/antigravity-public/",
    ), "Antigravity must use a locked vendor archive for the selected platform");
  for (const [argument, key] of [
    ["BUILD_BASE", "buildBase"],
    ["RUNTIME_BASE", "runtimeBase"],
  ])
    require(text("scripts/build/Dockerfile.antigravity-bases")
      .split("\n")
      .includes(`ARG ${argument}=${bases[key]}`), "Optional Antigravity base must match the public parent");
  const minimax = parse(text("deploy/harness/docker-compose.minimax-code.yml")).services["panda-force"];
  const [minimaxProfile] = JSON.parse(minimax.environment.PANDA_FORCE_MINIMAX_CODE_HARNESS_PROFILES);
  const minimaxLock = "scripts/build/minimax-tools/package-lock.json";
  require(!minimax.image &&
    minimaxProfile.deployment === "container" &&
    minimaxProfile.accountHome.startsWith(
      compose.services["panda-force"].environment.PANDA_FORCE_HOME + "/",
    ), "MiniMax Code must inherit the application image and keep its account under persistent state");
  require(json(minimaxLock).packages["node_modules/@minimax-ai/code"].version === bases.engineVersions.minimaxCode &&
    createHash("sha256").update(text(minimaxLock)).digest("hex") ===
      bases.minimaxLockSha256, "MiniMax Code lock differs from base metadata");
  const qwen = parse(text("deploy/harness/docker-compose.qwen-code.yml")).services["panda-force"];
  const [qwenProfile] = JSON.parse(qwen.environment.PANDA_FORCE_QWEN_CODE_HARNESS_PROFILES);
  const qwenLock = "scripts/build/qwen-tools/package-lock.json";
  const qwenProvider = json("deploy/harness/qwen-code-provider.example.json").modelProviders.openai[0];
  require(!qwen.image &&
    qwenProfile.deployment === "container" &&
    qwenProfile.command === "/usr/local/bin/qwen" &&
    [qwenProfile.settingsFile, qwen.environment.PANDA_FORCE_QWEN_CODE_API_KEY_FILE].every((target) =>
      qwen.volumes.some(
        (volume) => volume.target === target && volume.read_only === true && volume.bind?.create_host_path === false,
      ),
    ), "Qwen Code must inherit the application image and use private read-only provider/key files");
  require(qwenProvider.envKey === "QWEN_CODE_API_KEY" &&
    !qwenProvider.apiKey &&
    json(qwenLock).packages["node_modules/@qwen-code/qwen-code"].version === bases.engineVersions.qwenCode &&
    createHash("sha256").update(text(qwenLock)).digest("hex") ===
      bases.qwenLockSha256, "Qwen Code lock or example differs from base metadata");
  const zcodeLock = json("scripts/build/zcode-runtime.lock.json");
  require(zcodeLock.cliVersion === bases.engineVersions.zcode &&
    createHash("sha256").update(text("scripts/build/zcode-runtime.lock.json")).digest("hex") ===
      bases.zcodeLockSha256, "ZCode lock differs from base metadata");
  for (const mode of ["isolated", "shared", "cluster"])
    for (const document of parseAllDocuments(text(`panda-docs/static/downloads/kubernetes/panda-force-${mode}.yaml`))) {
      require(!document.errors.length, "Invalid Kubernetes template");
      const pod = document.toJS()?.spec?.template?.spec;
      if (pod) {
        for (const container of [...(pod.initContainers || []), ...pod.containers])
          require(container.image === image, `${mode}: application/init image differs from release`);
        for (const container of pod.containers) {
          if (container.env?.some((entry) => entry.name === "PANDA_FORCE_CLUSTER_ROLE" && entry.value === "gateway"))
            continue;
          require(pod.volumes?.some(
            (volume) =>
              volume.name === "panda-shm" &&
              volume.emptyDir?.medium === "Memory" &&
              volume.emptyDir?.sizeLimit === "8Gi",
          ) &&
            container.volumeMounts?.some((mount) => mount.name === "panda-shm" && mount.mountPath === "/dev/shm") &&
            container.resources?.limits?.memory ===
              "16Gi", `${mode}: missing bounded 8 GiB shared memory or compatible memory limit`);
        }
      }
    }
  for (const path of ["README.md", "README-zh.md", "release/community/README.md", "release/community/README-zh.md"])
    require(text(path).includes(installClone) &&
      text(path).includes(image) &&
      text(path).includes("Grok Build"), `${path}: incomplete release instructions`);
  for (const name of ["README.md", "README-zh.md"])
    require(text(name) === text("release/community/" + name), `${name}: public template differs`);
  for (const [readme, notes] of [
    ["README.md", "RELEASE_NOTES.md"],
    ["README-zh.md", "RELEASE_NOTES-zh.md"],
  ]) {
    require(text(readme).includes(`./${notes}`), `${readme}: link to the release notes`);
    require(!/^> \*\*PandaForce \d+\.\d+\.\d+\*\*/m.test(text(readme)), `${readme}: move release history to ${notes}`);
    require(text(notes) === text("release/community/" + notes), `${notes}: public template differs`);
    require(text(notes).includes(`## v${version}\n`), `${notes}: missing the current release`);
  }
  for (const path of ["README.md", "README-zh.md", "release/community/README.md", "release/community/README-zh.md"])
    require(!/panda-force:local|docker-compose\.build\.yml|VERIFICATION_PROFILE/.test(
      text(path),
    ), `${path}: installation must link to developer build instructions instead of mixing them into the release flow`);
  for (const directory of ["panda-docs/docs", "panda-docs/i18n/zh-Hans/docusaurus-plugin-content-docs/current"])
    for (const name of readdirSync(resolve(root, directory)).filter(
      (name) => name.endsWith(".md") && name !== "releases.md",
    )) {
      const path = `${directory}/${name}`;
      for (const match of text(path).matchAll(/hiforceai\/panda-force:(\d+\.\d+\.\d+)/g))
        require(match[1] === installationVersion, `${path}: outdated application image in the documentation`);
      if (["installation.md", "harness-runtimes.md", "storage.md"].includes(name))
        require(!text(path).includes("panda-force:local"), `${path}: end-user instructions must use the release image`);
      if (["installation.md", "harness-runtimes.md"].includes(name))
        require(text(path).includes(installClone), `${path}: installation must clone the selected branch`);
    }
  require(createHash("sha256").update(text("scripts/build/harness-engines.lock.json")).digest("hex") ===
    bases.engineLockSha256, "Harness lock differs from base metadata");
  return {
    passed: true,
    version,
    installationVersion,
    image,
    profile: bases.defaultProfile,
    matchedBaseSelectors: 6,
    grokHelpers: 2,
    zcodeProviderMount: true,
    qwenProviderMounts: true,
    kubernetesModes: 3,
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href)
  console.log(
    JSON.stringify(
      checkInstallation(process.argv[2] || resolve(fileURLToPath(new URL("../..", import.meta.url)))),
      null,
      2,
    ),
  );
