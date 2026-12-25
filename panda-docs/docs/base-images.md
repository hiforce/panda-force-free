---
title: Base image contents and purpose
---

PandaForce separates its reusable runtime toolchain from application code. Base images pre-install expensive, reviewed dependencies—Office, fonts, Chromium, FFmpeg, Conda and five Harness CLIs—so application builds only compile source code and package runnable assets.

## Choose a base pair

<div className="base-image-table">

| Layer | Contents | Image & usage |
| --- | --- | --- |
| **Rocky creative build base** | Rocky Linux 9, five Harness CLIs, Conda, native compilers, locked dev dependencies and the creative toolchain | `hiforceai/panda-force-build-base:rocky9-20261214` (pinned by immutable digest in Dockerfiles and Compose). |
| **Rocky creative runtime base** | Rocky Linux 9, five Harness CLIs, Conda, production dependencies and the same creative toolchain | `hiforceai/panda-force-runtime-base:rocky9-20261214` (paired by immutable digest). |
| **Application image** | Runtime base, application code, compiled browser bundles, CLI and startup entrypoint | `hiforceai/panda-force:0.2.32` — **ordinary Docker installations pull only this image.** |
| **Legacy Debian bases** | Earlier locked dependencies, Codex/Grok seed, FFmpeg and Noto CJK fonts | `engines-20261120-b3302dd60ade` — kept only for legacy builds and as the Debian seed. |

</div>

Both default Rocky bases and the `0.2.21` application image are published for **Linux amd64**. Match the Dockerfile, Compose overlay and `scripts/build/base-images.json` from the same source revision. For Harness account services and login, see [Harness Runtimes](harness-runtimes.md).

## Use the published base pair in your own CI

Ordinary installations only need `hiforceai/panda-force:0.2.32`. Base images are reusable dependency layers for source builds and self-hosted CI—not standalone web services.

### 1. Select the matched base images

The short tags below alias the exact digest-pinned pair in `scripts/build/base-images.json`:

```bash
export BUILD_BASE=hiforceai/panda-force-build-base:rocky9-20261214
export RUNTIME_BASE=hiforceai/panda-force-runtime-base:rocky9-20261214

# Optional prefetch (docker build pulls them automatically).
docker pull "$BUILD_BASE"
docker pull "$RUNTIME_BASE"
```

### 2. Build the complete application image

Run from the public repository root. [`Dockerfile.ci`](https://github.com/hiforce/panda-force-free/blob/main/Dockerfile.ci) is a portable multi-stage recipe for application-origin static assets (no BuildKit-only COPY or secret mounts required):

```bash
git clone --branch main --depth 1 https://github.com/hiforce/panda-force-free.git
cd panda-force-free

docker build --platform linux/amd64 -f Dockerfile.ci \
  --build-arg BUILD_BASE=hiforceai/panda-force-build-base:rocky9-20261214 \
  --build-arg RUNTIME_BASE=hiforceai/panda-force-runtime-base:rocky9-20261214 \
  --build-arg VERIFICATION_PROFILE=none \
  -t panda-force:local .

PANDA_FORCE_IMAGE=panda-force:local docker compose up -d --no-build
```

Run source checks separately from packaging, and manage registry credentials exclusively through CI—never bake registry or object-storage secrets into Dockerfiles, build args or layers. To build with an optional S3 CDN, use the standard `Dockerfile` and its BuildKit secret mount ([CDN build guide](cdn-build.md)).

### 3. Private mirrors, Compose builds and offline preparation

The [Compose source-build overlay](https://github.com/hiforce/panda-force-free/blob/main/docker-compose.build.yml) supports the same overrides:

```bash
export PANDA_FORCE_BUILD_BASE=hiforceai/panda-force-build-base:rocky9-20261214
export PANDA_FORCE_RUNTIME_BASE=hiforceai/panda-force-runtime-base:rocky9-20261214
export PANDA_FORCE_IMAGE=panda-force:local
docker compose -f docker-compose.yml -f docker-compose.build.yml up -d --build panda-force
```

- **Private registries:** Mirror both images to your registry, point `BUILD_BASE`/`RUNTIME_BASE` at them, and keep pull credentials in CI/registry tooling.
- **Air-gapped hosts:** Preload both images with `docker save` / `docker load` and reference the imported tags explicitly (note that loading into Docker does not populate a Kubernetes `containerd` store). Always keep existing Compose state volumes when replacing the application image.

## Conda environments

Both `rocky9-20261214` bases include **Miniforge3 26.9.4-2 (Conda 26.9.4)** at `/opt/conda`, while keeping the default creative Python 3.11 environment and `PATH` unchanged.

Because the application user cannot write to `/opt/conda`, create project environments inside an authorized persistent workspace:

```sh
export CONDA_PKGS_DIRS="$PWD/.panda/cache/conda/pkgs"
export CONDA_ENVS_PATH="$PWD/.panda/environments"
conda create --prefix "$CONDA_ENVS_PATH/analysis" python=3.11
conda run --prefix "$CONDA_ENVS_PATH/analysis" python --version
```

Keep the environment prefix and package cache on the same persistent workspace mount across container updates. Installing additional packages requires network access to an approved channel, and environment reuse is platform/ABI-specific.

_Maintainer note:_ To reproduce the Conda layer offline, download the installer from `scripts/build/conda-runtime.lock.json`, verify its SHA-256, stage it as `miniforge.sh` alongside the lock and `scripts/build/Dockerfile.conda-bases`, and build `build-base` / `runtime-base` with `--network=none` on top of `condaParentBuildBase` / `condaParentRuntimeBase` in `scripts/build/base-images.json`.

## Rocky creative runtime inventory

<div className="base-image-table">

| Capability | Preinstalled tools | Purpose |
| --- | --- | --- |
| **Core runtime** | Node.js, Bun, Python 3.11 venv, Miniforge3/Conda, Git, OpenSSH, curl, ZIP tools, fontconfig | Run scripts, manage isolated Python envs, fetch authorized resources and handle archives. |
| **Harness engines** | Codex CLI (`0.177.4`), Grok Build (`1.0.112`), ZCode CLI (`0.18.0`), MiniMax Code CLI (`0.8.8`), Qwen Code CLI (`0.30.0`) | Launch native engine sessions; accounts and mutable credentials stay outside images. |
| **Slides** | PptxGenJS, python-pptx, LibreOffice Impress, Poppler (`pdfinfo`, `pdftotext`, `pdftoppm`), pdf2image | Author editable PPTX decks, export PDFs and generate page previews. |
| **Images** | Sharp, Pillow | Resize, composite, convert and render multilingual text onto images. |
| **Research** | Tesseract OCR (EN/SC/TC), PyMuPDF, pypdf, MarkItDown, httpx, Beautiful Soup, lxml, trafilatura, NumPy, pandas, Matplotlib | Extract text from PDFs/Office files, analyze data and render charts. |
| **Writing & spreadsheets** | LibreOffice Writer/Calc, Pandoc, docx, python-docx, ExcelJS, openpyxl, ReportLab, markdown-it, KaTeX | Create/convert DOCX, XLSX, Markdown and PDF files with math rendering. |
| **Web** | Playwright + matched Chromium, Cheerio | Inspect HTML and render browser screenshots/PDFs (separate from app test runners). |
| **Video** | FFmpeg, FFprobe (H.264), MoviePy | Compose and encode silent motion-graphics MP4 videos. |
| **Fonts** | Noto Sans/Serif, CJK SC/HK/TC/JP/KR, Arabic/Urdu/Hebrew/Indic/Thai, Noto Mono, Liberation, DejaVu, WenQuanYi | Render multilingual typography reliably across slides, documents, images and video. |

</div>

Verified toolchain baseline: Rocky Linux **9.9**, Node.js **22.23.4**, Python **3.11.13**, Miniforge3/Conda **26.9.4**, LibreOffice **26.8.3.1**, FFmpeg **7.1.5**, PptxGenJS **4.0.1**, Codex CLI **0.177.4**, Grok Build **1.0.112**, ZCode CLI **0.18.0**, MiniMax Code CLI **0.8.8** and Qwen Code CLI **0.30.0**. Run `panda-tools inventory` inside any rebuilt image for its exact package list.

## Find installed tools before reinstalling

Run these commands inside the **actual execution environment** before installing packages into a workspace:

```bash
panda-tools doctor
panda-tools fonts
panda-tools inventory
panda-tools resolve pptxgenjs
```

- Creative Node packages live under `/opt/panda-creative/node/node_modules`; the Python venv lives under `/opt/panda-creative/python`.
- CommonJS picks up `NODE_PATH`; for ESM, use `createRequire` or import the absolute path returned by `panda-tools resolve`.
- Pass a distinct writable `-env:UserInstallation=file:///...` directory to each concurrent LibreOffice conversion.
- Note that container images do not install tools onto an external SSH host or a shared host Codex daemon.

## Maintainer guide: inputs, rebuilds and monthly refresh

<div className="base-image-table">

| File | Responsibility |
| --- | --- |
| `scripts/build/creative-tools/manifest.json` | Capability profiles, plugin declarations, regional fonts and Rocky package mappings. |
| `scripts/build/creative-tools/package.json` & `bun.lock` | Pinned Node creative tools and dependency graph. |
| `scripts/build/creative-tools/requirements.in` & `requirements.lock` | Reviewed Python roots and hashed lockfile. |
| `scripts/build/creative-tools/sources.lock.json` | Checksum-verified Office archive and RPM repository URLs. |
| `scripts/build/harness-engines.lock.json` & `*-runtime.lock.json` | Reviewed Harness CLI versions, checksums and license inputs. |
| `scripts/build/Dockerfile.rocky-bases` & layer Dockerfiles | Creative base recipe plus ZCode, MiniMax, Qwen and Conda overlays. |

</div>

When adding or upgrading tool dependencies, update these maintained inputs rather than installing ad hoc into a running container.

### Rebuild and select Rocky bases

From a clean checkout with Docker, Node.js and Bun:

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

The offline smoke test generates editable slides, PDFs, previews, CJK typography, spreadsheets, browser captures and H.264 video without requiring a model account. For the layered Harness/Conda base recipes, apply the ZCode, MiniMax, Qwen and Conda Dockerfiles in sequence before recording final immutable digests in `scripts/build/base-images.json`.

The base builder supports `--rocky-image`, `--seed-image`, `--npm-registry` and `--pull-policy` (`always` | `if-not-present` | `never`).

### Monthly refresh

1. Refresh Harness engine locks with `node scripts/build/harness-engines.mjs refresh` and rebuild/verify the seed ([monthly Harness refresh](building.md#monthly-harness-engine-refresh)).
2. Refresh creative locks with `node scripts/build/refresh-creative-tools.mjs --uv /path/to/reviewed/uv` (reviewed resolver: **uv 0.13.9**; pass `--office-version` to pin a specific Office release).
3. Review diffs and licenses, validate profiles, rebuild with `--refresh-system --pull-policy always` (and `--seed-image` when updated), then apply the Harness/Conda layers.
4. Verify inventories, CLI/protocol checks, offline creative smoke and application startup.
5. Publish immutable digests, update selectors and keep the prior pair for rollback.

See [Source development](building.md) for legacy Debian recipes and [CDN build guide](cdn-build.md) for optional static CDN delivery.
