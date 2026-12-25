---
title: 基础镜像的内容与用途
---

PandaForce 将可复用的工具链与应用源码解耦。基础镜像预先安装了体积大且经过审核的依赖（Office、字体、Chromium、FFmpeg、Conda 以及五种 Harness CLI），使应用构建只需编译源码和打包资源，创作任务也能开箱即用。

## 选择配套的基础镜像

<div className="base-image-table">

| 层 | 内容 | 镜像与用途 |
| --- | --- | --- |
| **Rocky 创作构建基础镜像** | Rocky Linux 9、五种 Harness CLI、Conda、原生编译工具、锁定开发依赖与创作工具链 | `hiforceai/panda-force-build-base:rocky9-20261214`（Dockerfile 与 Compose 默认按不可变摘要固定）。 |
| **Rocky 创作运行基础镜像** | Rocky Linux 9、五种 Harness CLI、Conda、生产依赖与同一套创作工具链 | `hiforceai/panda-force-runtime-base:rocky9-20261214`（配套不可变摘要）。 |
| **应用镜像** | 运行基础镜像、应用代码、编译后前端资源、CLI 与启动入口 | `hiforceai/panda-force:0.2.31` — **普通 Docker 安装只需拉取此镜像。** |
| **旧版 Debian 基础镜像** | 早期锁定依赖、Codex/Grok seed、FFmpeg 与 Noto CJK 字体 | `engines-20261120-b3302dd60ade` — 仅用于旧环境兼容或作为 Debian seed。 |

</div>

默认 Rocky 基础镜像与 `0.2.21` 应用镜像均公开面向 **Linux amd64**。请保持 Dockerfile、Compose 叠加文件与 `scripts/build/base-images.json` 来自同一源码版本。Harness 账户服务与登录见 [Harness Runtime 配置指南](harness-runtimes.md)。

## 在自建 CI 中使用公开基础镜像 {#use-the-published-base-pair-in-your-own-ci}

普通安装只需拉取 `hiforceai/panda-force:0.2.31`。基础镜像是供源码构建和自建 CI 使用的依赖层，并非独立运行的 Web 服务。

### 1. 选择配套基础镜像

以下短标签与 `scripts/build/base-images.json` 中的不可变摘要指向同一对镜像：

```bash
export BUILD_BASE=hiforceai/panda-force-build-base:rocky9-20261214
export RUNTIME_BASE=hiforceai/panda-force-runtime-base:rocky9-20261214

# 可选提前拉取（docker build 时也会自动拉取）。
docker pull "$BUILD_BASE"
docker pull "$RUNTIME_BASE"
```

### 2. 构建完整应用镜像

以公开源码仓库根目录作为构建上下文。[`Dockerfile.ci`](https://github.com/hiforce/panda-force-free/blob/main/Dockerfile.ci) 采用通用多阶段构建指令（不依赖 BuildKit 专用 COPY 或密钥挂载），输出应用源站静态资源镜像：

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

源码检查请与打包分开执行，镜像仓库凭据由 CI 独立管理，切勿将仓库或对象存储密钥写入 Dockerfile、构建参数或镜像层。如需启用 S3 CDN，请改用标准 `Dockerfile` 与 BuildKit 密钥挂载（见 [CDN 构建指南](cdn-build.md)）。

### 3. 私有镜像仓库、Compose 构建与离线准备

[Compose 源码构建叠加文件](https://github.com/hiforce/panda-force-free/blob/main/docker-compose.build.yml) 支持同样的覆盖参数：

```bash
export PANDA_FORCE_BUILD_BASE=hiforceai/panda-force-build-base:rocky9-20261214
export PANDA_FORCE_RUNTIME_BASE=hiforceai/panda-force-runtime-base:rocky9-20261214
export PANDA_FORCE_IMAGE=panda-force:local
docker compose -f docker-compose.yml -f docker-compose.build.yml up -d --build panda-force
```

- **私有仓库：** 将两份基础镜像同步至自有仓库，通过 `BUILD_BASE`/`RUNTIME_BASE` 指向镜像地址，凭据由 CI 或镜像工具独立管理。
- **离线构建主机：** 可通过 `docker save` / `docker load` 预先导入两份基础镜像并显式指定本地标签（注意导入 Docker 不会自动同步到 Kubernetes `containerd`）。替换应用镜像时请保留原有 Compose 状态卷。

## Conda 环境

两份 `rocky9-20261214` 基础镜像均在 `/opt/conda` 内置了 **Miniforge3 26.9.4-2（Conda 26.9.4）**，同时保持默认创作 Python 3.11 环境与 `PATH` 不变。

应用运行用户不可写入 `/opt/conda`，请在已授权的持久化项目工作区内按需创建环境：

```sh
export CONDA_PKGS_DIRS="$PWD/.panda/cache/conda/pkgs"
export CONDA_ENVS_PATH="$PWD/.panda/environments"
conda create --prefix "$CONDA_ENVS_PATH/analysis" python=3.11
conda run --prefix "$CONDA_ENVS_PATH/analysis" python --version
```

替换容器时需保持工作区挂载路径一致。安装新包依赖允许访问的软件源与网络，环境复用受平台和 ABI 约束。

_维护者说明：_ 如需离线复现 Conda 层，按 `scripts/build/conda-runtime.lock.json` 下载安装器并校验 SHA-256，将其命名为 `miniforge.sh` 与锁文件、`scripts/build/Dockerfile.conda-bases` 放入独立上下文，再基于 `scripts/build/base-images.json` 中的 `condaParentBuildBase` / `condaParentRuntimeBase` 以 `--network=none` 构建 `build-base` 和 `runtime-base`。

## Rocky 创作运行环境清单

<div className="base-image-table">

| 能力 | 预装内容 | 用途 |
| --- | --- | --- |
| **通用环境** | Node.js、Bun、Python 3.11 虚拟环境、Miniforge3/Conda、Git、OpenSSH、curl、ZIP 工具、fontconfig | 运行脚本、创建独立 Python 环境、拉取授权资源与处理归档。 |
| **Harness 引擎** | Codex CLI（`0.177.4`）、Grok Build（`1.0.112`）、ZCode CLI（`0.18.0`）、MiniMax Code CLI（`0.8.8`）、Qwen Code CLI（`0.30.0`） | 启动原生引擎会话；账号与凭据均保存在镜像之外。 |
| **幻灯片** | PptxGenJS、python-pptx、LibreOffice Impress、Poppler（`pdfinfo`/`pdftotext`/`pdftoppm`）、pdf2image | 生成可编辑 PPTX、转 PDF 与渲染页面预览。 |
| **图像** | Sharp、Pillow | 缩放、合成、转换格式并渲染多语言文字。 |
| **研究** | Tesseract OCR（英/简/繁）、PyMuPDF、pypdf、MarkItDown、httpx、Beautiful Soup、lxml、trafilatura、NumPy、pandas、Matplotlib | 解析 PDF/Office、提取正文、数据分析与绘图。 |
| **写作与表格** | LibreOffice Writer/Calc、Pandoc、docx、python-docx、ExcelJS、openpyxl、ReportLab、markdown-it、KaTeX | 创建和转换 DOCX/XLSX/Markdown/PDF 并渲染数学公式。 |
| **网页** | Playwright 及配套 Chromium、Cheerio | 检查 HTML、生成网页截图与 PDF（独立于应用测试环境）。 |
| **视频** | FFmpeg、FFprobe（H.264）、MoviePy | 合成与编码无声动态图文 MP4。 |
| **字体** | Noto Sans/Serif、CJK SC/HK/TC/JP/KR、阿拉伯/乌尔都/希伯来/印度/泰文字体、Noto Mono、Liberation、DejaVu、文泉驿 | 保证多语言内容在幻灯片、文档、图像与视频中正确渲染。 |

</div>

已验证工具链基线：Rocky Linux **9.9**、Node.js **22.23.4**、Python **3.11.13**、Miniforge3/Conda **26.9.4**、LibreOffice **26.8.3.1**、FFmpeg **7.1.5**、PptxGenJS **4.0.1**、Codex CLI **0.177.4**、Grok Build **1.0.112**、ZCode CLI **0.18.0**、MiniMax Code CLI **0.8.8** 与 Qwen Code CLI **0.30.0**。每次重建的实际软件清单以镜像内 `panda-tools inventory` 为准。

## 安装前先查找现有工具

在工作区重新安装包之前，请先在**实际执行环境**中核对预装清单：

```bash
panda-tools doctor
panda-tools fonts
panda-tools inventory
panda-tools resolve pptxgenjs
```

- 创作 Node 包位于 `/opt/panda-creative/node/node_modules`，Python 虚拟环境位于 `/opt/panda-creative/python`。
- CommonJS 可直接借助 `NODE_PATH` 解析；ESM 请使用 `createRequire` 或导入 `panda-tools resolve` 返回的绝对路径。
- 并发运行 LibreOffice 转换时，请为每个任务分配独立可写的 `-env:UserInstallation=file:///...` 目录。
- 容器镜像不会把工具装到外部 SSH 宿主机或共享 Codex 守护进程上。

## 维护者指南：维护输入、重建与月度刷新

<div className="base-image-table">

| 文件 | 维护职责 |
| --- | --- |
| `scripts/build/creative-tools/manifest.json` | 能力 profile、插件声明、区域字体与 Rocky 系统包映射。 |
| `scripts/build/creative-tools/package.json` 与 `bun.lock` | 锁定的 Node 创作工具与依赖图。 |
| `scripts/build/creative-tools/requirements.in` 与 `requirements.lock` | 审核后的 Python 根依赖与带哈希锁文件。 |
| `scripts/build/creative-tools/sources.lock.json` | 经校验的官方 Office 归档与 RPM 源地址。 |
| `scripts/build/harness-engines.lock.json` 及各 `*-runtime.lock.json` | Harness CLI 审核版本、校验和与许可输入。 |
| `scripts/build/Dockerfile.rocky-bases` 及各层 Dockerfile | 创作基础配方，以及 ZCode、MiniMax、Qwen 与 Conda 叠加层。 |

</div>

新增或升级工具依赖时，请更新上述维护输入并重建基础镜像，而不要仅在运行中的容器里临时安装。

### 构建并选用 Rocky 基础镜像

在干净源码目录中准备 Docker、Node.js 和 Bun：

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

离线冒烟测试会实际生成可编辑幻灯片、PDF、预览图、中文排版、表格、网页截图与 H.264 视频，无需配置模型账号。如需叠加完整 Harness 与 Conda 层，请依次构建对应 Dockerfile 并将最终不可变摘要记录到 `scripts/build/base-images.json`。

构建器支持 `--rocky-image`、`--seed-image`、`--npm-registry` 及 `--pull-policy`（`always` | `if-not-present` | `never`）。

### 每月刷新

1. 运行 `node scripts/build/harness-engines.mjs refresh` 刷新 Harness 锁文件，并按 [每月更新 Harness 引擎](building.md#每月更新-harness-引擎) 重建与验证 seed。
2. 运行 `node scripts/build/refresh-creative-tools.mjs --uv /path/to/reviewed/uv` 刷新创作锁文件（审核版本为 **uv 0.13.9**；可通过 `--office-version` 固定 Office 版本）。
3. 审查变更与许可，验证 profile，使用 `--refresh-system --pull-policy always` 重建基础镜像并依次叠加 Harness/Conda 层。
4. 核对软件清单、CLI 协议、离线创作冒烟与应用启动表现。
5. 发布新的不可变摘要、更新选择器，并保留上一对镜像用于回滚。

旧版 Debian 配方见 [编译源码与基础镜像](building.md)，可选静态资源分发见 [CDN 构建指南](cdn-build.md)。
