---
title: Build and check the source
---

PandaForce is organized into `src/client`, `src/server` and `src/shared`. Keep authentication before route dispatch, preserve native request IDs, validate external payloads at boundaries, and write code comments and commit messages in English.

## Verify locally

```bash
bun install --frozen-lockfile
npm rebuild node-pty --build-from-source
bun run verify
```

Full verification targets Linux with Node.js 22+, Bun 1.4.2, Codex CLI `0.171.0`, Vim and Playwright Chromium/WebKit (`bun x playwright install chromium webkit`). Disposable PostgreSQL tests use local PostgreSQL binaries when installed, or Docker otherwise. Normal verification requires no model account or production credentials.

- **What `verify` covers:** dependency boundaries and cycle checks, i18n locale contracts, TypeScript/`checkJs`, DOM element declarations, ESLint, formatting, client builds, unit tests, integration tests and browser suites (logs go to `.artifacts/verification/`).
- **Run individual phases:** `bun run check:dependencies`, `bun run typecheck`, `bun run lint`, `bun run test:unit`, `bun run test:integration`, `bun run test:browser`, or target one browser suite via `bun scripts/testing/run.mjs browser cache-identity.e2e.mjs`.
- **Regenerating generated contracts:** Run `bun run format` for formatting, `bun scripts/i18n/validate.mjs --write` after editing locale catalogs, and `bun scripts/quality/dom-types.mjs --write` after editing DOM IDs/tags.
- **Gated live diagnostics:** Tests under `tests/live` and `tests/tooling` (see `scripts/testing/suites.json`) are excluded from normal builds; live native-turn diagnostics require `PANDA_FORCE_LIVE_TESTS=1 bun scripts/testing/run.mjs live app-server.live.test.ts` with a disposable account.

## Run from source

Install Bun 1.4.2, Node.js 22+, Git, Python 3 and a C++ build toolchain. Keep model accounts and application state outside the checkout:

```bash
bun install --frozen-lockfile
npm rebuild node-pty --build-from-source
npm install -g @openai/codex@0.171.0
codex login --device-auth
bun run start
```

## Development container

Build a custom image from your checkout using your own local tag:

```bash
export PANDA_FORCE_IMAGE=panda-force:source
docker compose -f docker-compose.yml -f docker-compose.build.yml build panda-force
docker compose -f docker-compose.yml -f docker-compose.build.yml up -d --no-build
```

Keep `PANDA_FORCE_IMAGE` consistent across commands. To enable Grok managed account renewal with a custom build, include all three Compose files:

```bash
docker compose -f docker-compose.yml -f docker-compose.build.yml \
  -f deploy/harness/docker-compose.grok.yml up -d --no-build
docker compose -f docker-compose.yml -f docker-compose.build.yml \
  -f deploy/harness/docker-compose.grok.yml \
  run --rm grok-auth grok --no-auto-update login --device-auth
```

Keep your existing account and workspace volumes when rebuilding. Packaging runs compilation and startup checks by default; run affected source tests separately.

## Container base images

PandaForce `0.2.21` defaults to the public **Rocky Linux 9 creative build/runtime base pair** (`rocky9-20261210`, `linux/amd64`), bundling five Harness CLIs, Miniforge3/Conda and the complete creative toolchain. See [Base image contents and purpose](base-images.md) for the full inventory, `Dockerfile.ci` self-hosted CI workflow, and private registry overrides (`PANDA_FORCE_BUILD_BASE` / `PANDA_FORCE_RUNTIME_BASE` or `BUILD_BASE` / `RUNTIME_BASE`).

## Build your own base images

To rebuild the Rocky bases after updating reviewed tool locks, follow [Rebuild and select Rocky bases](base-images.md#rebuild-and-select-rocky-bases).

The older Debian base chain (**core → media → Harness engines**) remains available only as a legacy option and as the Debian seed for the Rocky builder.

<details>
<summary>Advanced: rebuild the legacy Debian base pair</summary>

```bash
# 1. Locked dependency cores.
docker build --platform linux/amd64 -f scripts/build/Dockerfile.bases --target build-base \
  --build-arg APT_MIRROR=http://deb.debian.org --build-arg NPM_REGISTRY=https://registry.npmjs.org \
  -t panda-build:legacy-core .
docker build --platform linux/amd64 -f scripts/build/Dockerfile.bases --target runtime-base \
  --build-arg APT_MIRROR=http://deb.debian.org --build-arg NPM_REGISTRY=https://registry.npmjs.org \
  -t panda-runtime:legacy-core .
# 2. Media overlay.
docker build --platform linux/amd64 -f scripts/build/Dockerfile.media-bases --target build-base \
  --build-arg BUILD_BASE=panda-build:legacy-core --build-arg RUNTIME_BASE=panda-runtime:legacy-core \
  -t panda-build:legacy-media .
docker build --platform linux/amd64 -f scripts/build/Dockerfile.media-bases --target runtime-base \
  --build-arg BUILD_BASE=panda-build:legacy-core --build-arg RUNTIME_BASE=panda-runtime:legacy-core \
  -t panda-runtime:legacy-media .
# 3. Reviewed native Harness engines.
node scripts/build/harness-engines.mjs prepare --output .artifacts/legacy-engine-inputs
docker build --platform linux/amd64 -f scripts/build/Dockerfile.engine-bases --target build-base \
  --build-arg BUILD_BASE=panda-build:legacy-media --build-arg RUNTIME_BASE=panda-runtime:legacy-media \
  -t panda-build:legacy-engines .artifacts/legacy-engine-inputs
docker build --platform linux/amd64 -f scripts/build/Dockerfile.engine-bases --target runtime-base \
  --build-arg BUILD_BASE=panda-build:legacy-media --build-arg RUNTIME_BASE=panda-runtime:legacy-media \
  -t panda-runtime:legacy-engines .artifacts/legacy-engine-inputs
# 4. Select the legacy pair for the application.
export PANDA_FORCE_BUILD_BASE=panda-build:legacy-engines
export PANDA_FORCE_RUNTIME_BASE=panda-runtime:legacy-engines
docker compose -f docker-compose.yml -f docker-compose.build.yml up -d --build
```

When refreshing the Rocky seed, pass the verified **Debian engine build** image to `creative-tools.mjs build --seed-image ...` (not a Rocky image).

</details>

## Monthly Harness engine refresh

During monthly maintenance, refresh and review `scripts/build/harness-engines.lock.json`, then rebuild and verify the Debian seed before rebuilding the Rocky bases:

```bash
node scripts/build/harness-engines.mjs refresh
node scripts/build/harness-engines.mjs prepare --output .artifacts/harness-engine-inputs

docker build -f scripts/build/Dockerfile.engine-bases --platform linux/amd64 \
  --target build-base -t my-registry/panda-force-build-base:NEW_FIXED_TAG \
  .artifacts/harness-engine-inputs
docker build -f scripts/build/Dockerfile.engine-bases --platform linux/amd64 \
  --target runtime-base -t my-registry/panda-force-runtime-base:NEW_FIXED_TAG \
  .artifacts/harness-engine-inputs
```

Verify CLI versions and protocol initialization in disposable containers without credentials, publish the reviewed seed, then follow [Monthly refresh](base-images.md#monthly-refresh) to rebuild the Rocky creative, Harness and Conda layers and update `scripts/build/base-images.json`. The engine manifest lives at `/opt/panda-harness/engines.json` and the Grok license at `/opt/panda-harness/licenses/grok-LICENSE`.

## Select release verification scope

Container builds default to `VERIFICATION_PROFILE=none` (compilation and packaging only), with regression suites run independently. To run a targeted or full build-time verification profile:

```bash
docker build --build-arg VERIFICATION_PROFILE=brand -t panda-force:brand-review .
```

- `brand` verifies brand rendering, image-proof contracts and startup assets in Chromium/WebKit.
- `cdn` verifies build-time static CDN publication ([CDN build guide](cdn-build.md)).
- `full` runs the complete verification plan.

## Refresh README and Bot screenshots

After building client assets, run from the repository root (both scripts launch a disposable app with fictional English/Chinese demo data and require no model account):

```bash
bun scripts/release/capture-readme.mjs
bun scripts/release/capture-bot-usecase.mjs
```

Set `PANDA_FORCE_README_SCREENSHOTS` to customize the output directory (default: `panda-docs/static/img`).

## Build the help website

The Docusaurus help site under `panda-docs/` is built separately from the application bundle and requires **Node.js 22 or newer**:

```bash
cd panda-docs
bun install --frozen-lockfile
bun run build
bun run serve
```

Generated static HTML is written to `panda-docs/build` (excluded from Git). Note that the help toolchain currently inherits a low-severity upstream [deepmerge advisory](https://github.com/advisories/GHSA-gcqx-w48m-w2h4) with no upstream patch listed; audit application dependencies separately.
