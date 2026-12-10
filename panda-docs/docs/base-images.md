---
title: Base image contents and purpose
---

PandaForce 0.2.3 source separates the reusable toolchain from application code. A base image installs expensive, reviewed dependencies once. Later application builds reuse those layers, compile the checked-out source and package a runnable application. This avoids downloading Office, fonts, browser binaries and language packages during every creation task.

## Choose a base pair

<div className="base-image-table">

| Layer                               | Contents                                                                                                                         | Purpose and availability                                                                                                                                                                                           |
| ----------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Default Rocky creative build base   | Rocky Linux 9, five Harness CLIs, native compilers, locked application development dependencies and the creative inventory below | Public `hiforceai/panda-force-build-base:rocky9-20261210`, selected by immutable digest in the source Dockerfile and Compose build overlay.                                                  |
| Default Rocky creative runtime base | Rocky Linux 9, five Harness CLIs, application production dependencies and the same creative inventory                            | Public `hiforceai/panda-force-runtime-base:rocky9-20261210`, paired by its own immutable digest. Runs tasks with expensive tools already installed.                                          |
| Application image                   | Selected runtime, application source, compiled browser assets, CLI and startup command                                           | Runnable `hiforceai/panda-force:0.2.20`; the normal installation pulls this image.                                                                                                                                  |
| Legacy Debian build/runtime bases   | The earlier locked application dependencies, Harness engines, FFmpeg and Noto CJK fonts                                          | The `engines-20261120-b3302dd60ade` pair remains available for explicitly selected compatible legacy builds and as the reviewed Debian Harness seed. It is not the 0.2.3 default or the complete creative toolset. |

</div>

Both public bases include the pinned Claude Code setup script and dependency lock in `/opt/panda-claude-setup`. Run the setup script explicitly or provide an existing host CLI to configure Claude Code. See the [Harness setup guide](harness-runtimes.md#choose-host-or-container-mode).

The stable 0.2.20 application image and both default Rocky creative bases are public for **Linux amd64**. Use the matching `v0.2.20` source and installation files. The Dockerfile, Compose overlay and `scripts/build/base-images.json` pin the actual published build/runtime digests; the two roles use distinct image references. Their installed inventories match the reviewed creative inputs. [Codex and Grok container setup](harness-runtimes.md) covers account services and login.

The container userspace is independent of the host distribution. A Rocky host can run either pair; choose the Rocky pair when you want that userspace and the complete creative toolset. The current recipe targets **Linux amd64**.

## Use the published base pair in your own CI

Only the complete application image is needed for ordinary installation. A base image is a reusable dependency layer, not a standalone PandaForce web service. Both roles use Rocky Linux 9 and Linux amd64. The build base contains compilers and development dependencies; the runtime base contains the production tools and libraries used by the final application.

### 1. Select the matched base images

The short names are published aliases of the exact digest-pinned pair:

```bash
export BUILD_BASE=hiforceai/panda-force-build-base:rocky9-20261210
export RUNTIME_BASE=hiforceai/panda-force-runtime-base:rocky9-20261210

# Optional prefetch (a normal build pulls them automatically).
docker pull "$BUILD_BASE"
docker pull "$RUNTIME_BASE"
```

The older long tags remain valid; the Dockerfiles and Compose default selectors use immutable digests. Match both bases to the checked-out source's `scripts/build/base-images.json`.

### 2. Build the complete application image

Use the public source repository's root as the build context. The dedicated [`Dockerfile.ci`](https://github.com/hiforce/panda-force-free/blob/main/Dockerfile.ci) is a portable multi-stage recipe for source builds with application-origin static assets. It avoids BuildKit-only COPY and secret-mount instructions and shares the normal locked dependency and application packaging checks. Use the latest public `main` or `develop` checkout containing this recipe.

```bash
git clone --branch main --depth 1 https://github.com/hiforce/panda-force-free.git
cd panda-force-free

# Default digest-pinned pair, or explicitly supply the matching aliases:
docker build --platform linux/amd64 -f Dockerfile.ci \
  --build-arg BUILD_BASE=hiforceai/panda-force-build-base:rocky9-20261210 \
  --build-arg RUNTIME_BASE=hiforceai/panda-force-runtime-base:rocky9-20261210 \
  --build-arg VERIFICATION_PROFILE=none \
  -t panda-force:local .

PANDA_FORCE_IMAGE=panda-force:local docker compose up -d --no-build
```

CI may publish the resulting **application image** to the operator's own registry. Execute the selected source checks separately from packaging; use normal CI-managed registry authentication. Never put registry or object-storage credentials into the Dockerfile, build context, arguments or image. For an explicitly enabled CDN, use the standard public `Dockerfile` and its separately managed BuildKit secret mechanism, not `Dockerfile.ci`.

### 3. Private mirrors, Compose builds and offline preparation

The general [Compose source-build overlay](https://github.com/hiforce/panda-force-free/blob/main/docker-compose.build.yml) supports the equivalent administrator overrides:

```bash
export PANDA_FORCE_BUILD_BASE=hiforceai/panda-force-build-base:rocky9-20261210
export PANDA_FORCE_RUNTIME_BASE=hiforceai/panda-force-runtime-base:rocky9-20261210
export PANDA_FORCE_IMAGE=panda-force:local
docker compose -f docker-compose.yml -f docker-compose.build.yml up -d --build panda-force
```

Replace the two referenced images with verified equivalents in your private registry if required; use independent CI-managed registry credentials. For an isolated build host, preload both approved images (for example, Docker save/load) and select the locally imported references explicitly. Additional builder/frontend inputs must also be available; loading images into Docker alone does not populate a Kubernetes containerd image store. Keep the two roles separate, and preserve the existing Compose state volumes when replacing an application image.

## Conda environments

Both standard Rocky Linux 9 bases include Miniforge3 26.9.4-2 (Conda 26.9.4) at `/opt/conda`. The default creative Python 3.11 and its reviewed tools retain their original PATH and versions. The application user cannot write to the Conda base; create an opt-in environment inside an authorized persistent workspace instead.

```sh
export CONDA_PKGS_DIRS="$PWD/.panda/cache/conda/pkgs"
export CONDA_ENVS_PATH="$PWD/.panda/environments"
conda create --prefix "$CONDA_ENVS_PATH/analysis" python=3.11
conda run --prefix "$CONDA_ENVS_PATH/analysis" python --version
```

The environment prefix and package cache must be on the same persistent workspace mount when replacing a container. Installing new packages requires an approved package channel and network access; environment reuse is platform/ABI-specific. Automatic discovery, selection and management UI are not part of this release.

Maintainers can reproduce the layer using `scripts/build/Dockerfile.conda-bases` and `scripts/build/conda-runtime.lock.json`. Download the exact installer URL from the lock, verify SHA-256, stage it as `miniforge.sh` with the lock and recipe in a dedicated context, and build the `build-base` and `runtime-base` targets with the reviewed Qwen parent pair from `scripts/build/base-images.json` (`condaParentBuildBase` / `condaParentRuntimeBase`) using `--network=none`. Both published bases and the application build preserve immutable digests, while administrator overrides remain supported.

## Rocky creative runtime inventory

<div className="base-image-table">

| Capability               | Preinstalled tools                                                                                                                                                                  | What they enable                                                                                                                         |
| ------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| Common environment       | Node.js, Bun, Python 3.11 isolated virtual environment, Git, OpenSSH client, curl, ZIP tools and fontconfig                                                                         | Run scripts, locate tools, fetch authorized resources and handle archives without task-time setup.                                       |
| Harness engines          | Codex CLI, Grok Build, ZCode CLI, MiniMax Code CLI and Qwen Code CLI                                                                                                                                                            | Start native engine sessions through the selected runtime. Login credentials and mutable account homes remain outside images.            |
| Slides                   | PptxGenJS, python-pptx, LibreOffice Impress, Poppler (`pdfinfo`, `pdftotext`, `pdftoppm`), pdf2image                                                                                | Author editable PPTX files, render them to PDF, check page counts/text and generate previews.                                            |
| Images                   | Sharp and Pillow                                                                                                                                                                    | Resize, composite, convert and inspect images; render text with the installed fonts.                                                     |
| Research                 | Tesseract English/Simplified Chinese/Traditional Chinese OCR, PyMuPDF, pypdf, MarkItDown Office/PDF readers, httpx, Beautiful Soup, lxml, trafilatura, NumPy, pandas and Matplotlib | Read source material, extract searchable text, analyze tables and produce charts.                                                        |
| Writing and spreadsheets | LibreOffice Writer/Calc, Pandoc, docx, python-docx, ExcelJS, openpyxl, ReportLab, markdown-it and KaTeX                                                                             | Create and convert DOCX/XLSX/Markdown/PDF files and render mathematical content.                                                         |
| Web                      | Playwright with its matched Chromium binary and Cheerio                                                                                                                             | Inspect HTML and produce browser screenshots/PDF files. This is a creative runtime toolset, separate from the application's test runner. |
| Video                    | FFmpeg, FFprobe, H.264 support and MoviePy                                                                                                                                          | Encode, combine and inspect video/audio and render text overlays.                                                                        |
| Fonts                    | Noto Sans/Serif, regional CJK SC/HK/TC/JP/KR families, Arabic/Urdu/Hebrew/Indic/Thai families, Noto Mono, Liberation, DejaVu and WenQuanYi                                          | Preserve multilingual text in slides, documents, images and video. Font license files are retained in the image.                         |

</div>

The reviewed build verified Rocky Linux **9.9**, Node.js **22.23.4**, Python **3.11.13**, LibreOffice **26.8.3.1**, FFmpeg **7.1.5**, Codex CLI **0.171.0**, Grok Build **1.0.89**, ZCode CLI **0.17.1**, MiniMax Code CLI **0.8.2**, Qwen Code CLI **0.29.6** and PptxGenJS **4.0.1**. These describe that verified build. The installed RPM inventory and `panda-tools inventory` are authoritative for each rebuild; system repository updates can change RPM versions.

The recipe copies portable Node/Bun/Harness binaries and font data from the reviewed seed, then installs Rocky RPMs and rebuilds native application modules on Rocky. It uses Rocky/EPEL/CRB packages, a checksum-verified RPM Fusion free repository package, and a checksum-verified official LibreOffice RPM archive. It does not copy Debian native `node_modules` into Rocky.

## Maintained inputs

<div className="base-image-table">

| File                                                                   | Responsibility                                                                                       |
| ---------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| `scripts/build/creative-tools/manifest.json`                           | Capability profiles, reviewed plugin/profile declarations, regional fonts and Rocky package mapping. |
| `scripts/build/creative-tools/package.json` and `bun.lock`             | Exact Node creative-tool versions and their resolved dependency graph.                               |
| `scripts/build/creative-tools/requirements.in` and `requirements.lock` | Reviewed Python roots and the resolved dependency graph with package hashes.                         |
| `scripts/build/creative-tools/sources.lock.json`                       | Official Office archive and RPM repository package URLs/checksums.                                   |
| `scripts/build/harness-engines.lock.json`                              | Reviewed Codex/Grok versions, checksums and license inputs for the Harness seed.                     |
| `scripts/build/Dockerfile.rocky-bases`                                 | Common creative layer and separate application build/runtime dependency stages.                      |

</div>

When a plugin needs another executable or library, update these maintained inputs, its profile and platform mapping. Review licenses, refresh the corresponding lock and rebuild both bases. Installing a dependency only in a running container or a temporary task directory does not maintain the next image. Unknown profiles, missing package mappings and inconsistent Node/Python declarations fail validation. Plugin input cannot choose an arbitrary execution image or supply installation commands to this builder.

The pinned Rocky bases use the reviewed creative toolchain and include the headless ZCode CLI from ZCode 3.18.2. The published bases include the pinned payload and upstream notices. Provider credentials are supplied at runtime. After rebuilding the creative parents, apply the [ZCode base recipe](https://github.com/hiforce/panda-force-free/blob/v0.2.3/deploy/harness/README.md#rebuild-the-rocky-base-images-with-zcode) to both images before selecting their new digests.

## Rebuild and select Rocky bases

Normal installations pull the application image, and normal source builds automatically pull the public base pair. Rebuild the bases only after changing reviewed tool inputs. From a clean matching checkout, with Docker, Node.js and Bun available:

```bash
node scripts/build/creative-tools.mjs validate
node scripts/build/creative-tools.mjs build \
  --work .artifacts/rocky-creative-build \
  --build-tag panda-force-build-base:rocky-local \
  --runtime-tag panda-force-runtime-base:rocky-local \
  --pull-policy if-not-present

docker run --rm --network none --entrypoint panda-tools \
  panda-force-runtime-base:rocky-local doctor
docker run --rm --network none --entrypoint node \
  -v "$PWD/scripts/build/creative-smoke.mjs:/tmp/creative-smoke.mjs:ro" \
  panda-force-runtime-base:rocky-local /tmp/creative-smoke.mjs

export PANDA_FORCE_BUILD_BASE=panda-force-build-base:rocky-local
export PANDA_FORCE_RUNTIME_BASE=panda-force-runtime-base:rocky-local
docker compose -f docker-compose.yml -f docker-compose.build.yml up -d --build
```

The offline smoke generates editable slides, renders a PDF and preview, checks Chinese text, exercises document/spreadsheet/image/research tools, captures a web page and encodes H.264 video. It needs no model account. Real engine inference is a separate, deliberately configured check.

For direct application builds, pass `--build-arg BUILD_BASE=...` and `--build-arg RUNTIME_BASE=...`. The application checks dependency compatibility and matching creative input digests. A version-only application update can reuse the same verified bases. After publishing your own pair, select immutable digests and retain the previous pair for rollback.

The base builder accepts `--rocky-image`, `--seed-image` and `--npm-registry` overrides. Pull policies are `always`, `if-not-present` and `never`; `never` requires the selected upstream images to exist locally. Docker registry login and deployment pull credentials are managed separately. Keep them outside source, build arguments and image layers. Ordinary application assets use the application origin; optional CDN settings remain administrator-owned.

## Find installed tools before installing again

Run these commands in the **actual execution environment**:

```bash
panda-tools doctor
panda-tools fonts
panda-tools inventory
panda-tools resolve pptxgenjs
```

Creative Node packages are under `/opt/panda-creative/node/node_modules`, and the Python virtual environment is under `/opt/panda-creative/python`. CommonJS can use the configured `NODE_PATH`. For ESM use `createRequire` or import the absolute entry returned by `panda-tools resolve`. A different working directory can cause module lookup failures even when the package is installed. Give each concurrent LibreOffice conversion a separate writable `-env:UserInstallation=file:///...` directory.

A container image does not install tools into an external SSH host or shared Codex daemon. Check the runtime where the selected Harness actually executes before relying on this inventory. Keep authentication/account directories on operator-managed persistent storage.

## Monthly refresh

1. Resolve and review the Harness update with `harness-engines.mjs refresh`; follow the [Harness seed build procedure](building.md#monthly-harness-engine-refresh), then select the verified seed by digest.
2. Refresh the creative locks with `node scripts/build/refresh-creative-tools.mjs --uv /path/to/reviewed/uv`. The current Python resolver is **uv 0.13.9**; the refresh resolves Node packages, hashed Python packages and the latest official stable Office archive. `--office-version` selects an explicitly reviewed Office version.
3. Review changes and licenses, validate the profiles, then run the base build above with `--refresh-system --pull-policy always` and the reviewed `--seed-image` when it changes.
4. Verify both installed inventories, CLI/protocol compatibility, offline creative output, application packaging/startup and the affected workflows. Record the actual RPM inventories, checksums and image digests.
5. Publish a new immutable pair to your selected registry, update the application selectors and release each application independently. Keep credentials and old rollback images separate from these artifacts.

This is a maintained manual workflow. Application startup and creation tasks do not automatically upgrade tools, and the source does not install a monthly background scheduler. See [source builds](building.md) for the optional legacy Debian base recipes and [CDN builds](cdn-build.md) for optional static resource delivery.

The release bases add the pinned MiniMax Code toolchain with `scripts/build/Dockerfile.minimax-bases` and the lock in `scripts/build/minimax-tools/`. The Linux SQLite binding is built from the locked sources using the verified Node headers.
