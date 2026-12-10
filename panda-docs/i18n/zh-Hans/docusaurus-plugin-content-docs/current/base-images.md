---
title: 基础镜像的内容与用途
---

PandaForce 0.2.3 源码将可复用工具环境与应用代码分开。基础镜像提前安装经过审核、下载和安装耗时较长的依赖，应用更新时复用这些层，再编译当前源码、组装可运行的应用镜像。这样，创作任务可以直接使用 Office、字体、浏览器和语言工具库。

## 选择配套的基础镜像

<div className="base-image-table">

| 层                            | 内容                                                                            | 目的及获取方式                                                                                                                                         |
| ----------------------------- | ------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 默认 Rocky 创作构建基础镜像   | Rocky Linux 9、五种 Harness CLI、原生编译工具、锁定的应用开发依赖和下表创作工具 | 已公开的 `hiforceai/panda-force-build-base:rocky9-20261210`，源码 Dockerfile 与 Compose 构建叠加文件按不可变摘要选择。           |
| 默认 Rocky 创作运行基础镜像   | Rocky Linux 9、五种 Harness CLI、应用生产依赖和相同创作工具                     | 已公开的 `hiforceai/panda-force-runtime-base:rocky9-20261210`，使用自己的配套不可变摘要；任务直接使用预装工具。                  |
| 应用镜像                      | 选定运行环境、应用源码、编译后的前端、CLI 和启动命令                            | 可直接运行的 `hiforceai/panda-force:0.2.20`，普通用户安装时拉取此镜像。                                                                                 |
| 旧版 Debian 构建/运行基础镜像 | 原有锁定应用依赖、Harness 引擎、FFmpeg 与 Noto CJK 字体                         | `engines-20261120-b3302dd60ade` 配套镜像保留，供明确选用的兼容旧环境或已审核的 Debian Harness seed 使用；它不是 0.2.3 默认环境，也不包含完整创作工具。 |

</div>

公开的构建和运行基础镜像都在 `/opt/panda-claude-setup` 提供 Claude Code 安装脚本和固定版本的依赖锁。可按需运行安装脚本，也可接入宿主机已安装的 CLI。参见 [Harness 配置指南](harness-runtimes.md#选择宿主机模式或容器模式)。

稳定版 0.2.20 应用镜像和默认配套的两种 Rocky 创作基础镜像均已公开，平台为 **Linux amd64**。使用配套的 `v0.2.20` 源码和安装文件。Dockerfile、Compose 与 `scripts/build/base-images.json` 固定实际公开的构建/运行摘要，两种用途分别引用各自镜像；安装清单与审核过的创作输入一致。[Codex 与 Grok 容器配置](harness-runtimes.md)说明账户服务和登录。

容器用户空间独立于宿主机发行版。Rocky 宿主机可以运行两种配套环境；需要 Rocky 用户空间和完整创作工具时选择 Rocky 配方。当前配方面向 **Linux amd64**。

## 在自建 CI 中使用公开基础镜像

普通 Docker 安装仅需要完整的应用镜像。基础镜像是可复用依赖层，不是独立运行的 PandaForce Web 服务。两者均为 Rocky Linux 9 / Linux amd64：构建镜像包含编译工具和开发依赖，运行镜像包含成品所需的生产工具和库。

### 1. 选择配套基础镜像

以下短标签和固定摘要所指的镜像完全相同：

```bash
export BUILD_BASE=hiforceai/panda-force-build-base:rocky9-20261210
export RUNTIME_BASE=hiforceai/panda-force-runtime-base:rocky9-20261210

# 可选：提前拉取，正常构建也会自动拉取。
docker pull "$BUILD_BASE"
docker pull "$RUNTIME_BASE"
```

原长标签继续有效。Dockerfile 和 Compose 默认使用不可变摘要；两份基础镜像应与所选源码的 `scripts/build/base-images.json` 版本配套。

### 2. 构建完整应用镜像

以公开源码仓库根目录为构建上下文。专用 [`Dockerfile.ci`](https://github.com/hiforce/panda-force-free/blob/main/Dockerfile.ci) 采用通用多阶段构建指令和应用源静态资源模式，不要求 BuildKit 专用 COPY、密钥挂载语法，复用同一套锁定依赖及应用打包校验。从包含该配方的公开 `main` 或 `develop` 获取源码：

```bash
git clone --branch main --depth 1 https://github.com/hiforce/panda-force-free.git
cd panda-force-free

# 默认使用固定摘要，也可显式指定匹配的短标签：
docker build --platform linux/amd64 -f Dockerfile.ci \
  --build-arg BUILD_BASE=hiforceai/panda-force-build-base:rocky9-20261210 \
  --build-arg RUNTIME_BASE=hiforceai/panda-force-runtime-base:rocky9-20261210 \
  --build-arg VERIFICATION_PROFILE=none \
  -t panda-force:local .

PANDA_FORCE_IMAGE=panda-force:local docker compose up -d --no-build
```

CI 可以将生成的**应用镜像**发布到用户自己的仓库，源码验证与打包分开执行。通过 CI 独立管理仓库认证，不将仓库或对象存储密钥放入 Dockerfile、构建上下文、构建参数或镜像。如果管理员主动启用 CDN，使用标准公开 `Dockerfile` 和独立的 BuildKit 密钥机制，而不是 `Dockerfile.ci`。

### 3. 私有镜像仓库覆盖、Compose 源码构建与离线准备

通用 [Compose 源码构建配置](https://github.com/hiforce/panda-force-free/blob/main/docker-compose.build.yml)也支持管理员覆盖：

```bash
export PANDA_FORCE_BUILD_BASE=hiforceai/panda-force-build-base:rocky9-20261210
export PANDA_FORCE_RUNTIME_BASE=hiforceai/panda-force-runtime-base:rocky9-20261210
export PANDA_FORCE_IMAGE=panda-force:local
docker compose -f docker-compose.yml -f docker-compose.build.yml up -d --build panda-force
```

如需私有镜像仓库，将两份基础镜像替换成已验证的同内容镜像引用，仓库凭据由 CI 独立管理。隔离构建主机可提前通过 Docker save/load 传输两份镜像并显式选择导入的本地标签；还需准备构建器、前端等必要输入。Docker 镜像加载并不会自动填充 Kubernetes containerd 镜像存储。两种角色不可混用，替换应用镜像时保留既有 Compose 状态卷。

## Conda 环境

标准 Rocky Linux 9 构建和运行基础镜像均在 `/opt/conda` 内置 Miniforge3 26.9.4-2（Conda 26.9.4）。默认创作 Python 3.11、工具链与 PATH 保持不变。应用用户不可写入 Conda 基础环境，应在授权的持久化项目工作区自行创建环境。

```sh
export CONDA_PKGS_DIRS="$PWD/.panda/cache/conda/pkgs"
export CONDA_ENVS_PATH="$PWD/.panda/environments"
conda create --prefix "$CONDA_ENVS_PATH/analysis" python=3.11
conda run --prefix "$CONDA_ENVS_PATH/analysis" python --version
```

替换容器后应挂载相同工作区及绝对环境路径。安装新依赖需要批准的软件包源及网络；环境复用受平台和 ABI 限制。本版本不包含自动发现、环境选择及管理界面。

维护者使用 `scripts/build/Dockerfile.conda-bases` 和 `scripts/build/conda-runtime.lock.json` 复现基础层：按锁定链接下载安装器并核验 SHA-256，将安装器命名为 `miniforge.sh`，与锁文件、配方置于独立构建上下文；选择 `scripts/build/base-images.json` 中的 `condaParentBuildBase` 和 `condaParentRuntimeBase`，使用 `--network=none` 分别构建 `build-base`、`runtime-base` 目标。公开基础镜像及应用构建继续固定摘要并保留管理员覆盖能力。

## Rocky 创作运行环境清单

<div className="base-image-table">

| 能力         | 预装内容                                                                                                                                        | 解决的问题                                                               |
| ------------ | ----------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| 通用环境     | Node.js、Bun、Python 3.11 独立虚拟环境、Git、OpenSSH 客户端、curl、ZIP 工具和 fontconfig                                                        | 执行脚本、查找工具、读取已授权资源和处理压缩包。                         |
| Harness 引擎 | Codex CLI、Grok Build、ZCode CLI、MiniMax Code CLI                                                                                                                         | 通过选定运行实例启动原生引擎会话；登录凭据和可变账户目录保存在镜像之外。 |
| 幻灯片       | PptxGenJS、python-pptx、LibreOffice Impress、Poppler 的 pdfinfo/pdftotext/pdftoppm、pdf2image                                                   | 创建可编辑 PPTX，转换 PDF，检查页数与文字，生成预览。                    |
| 图像         | Sharp、Pillow                                                                                                                                   | 缩放、合成、格式转换、图像检查与字体文字渲染。                           |
| 研究         | Tesseract 英文/简中/繁中 OCR、PyMuPDF、pypdf、MarkItDown Office/PDF 读取器、httpx、Beautiful Soup、lxml、trafilatura、NumPy、pandas、Matplotlib | 读取材料、提取文字、分析表格并生成图表。                                 |
| 写作与表格   | LibreOffice Writer/Calc、Pandoc、docx、python-docx、ExcelJS、openpyxl、ReportLab、markdown-it、KaTeX                                            | 创建和转换 DOCX/XLSX/Markdown/PDF，呈现数学内容。                        |
| 网页         | Playwright 及其版本匹配的 Chromium、Cheerio                                                                                                     | 检查 HTML、网页截图和导出 PDF；该工具箱独立于应用的测试运行器。          |
| 视频         | FFmpeg、FFprobe、H.264 支持、MoviePy                                                                                                            | 编码、合成、检查音视频及渲染文字叠加。                                   |
| 字体         | Noto Sans/Serif、区域 CJK SC/HK/TC/JP/KR、阿拉伯文/乌尔都文/希伯来文/印度文字/泰文、Noto Mono、Liberation、DejaVu、文泉驿                       | 在幻灯片、文档、图像和视频中保留多语言文字；镜像保留字体许可文件。       |

</div>

已验证构建的实际版本包括 Rocky Linux **9.9**、Node.js **22.23.4**、Python **3.11.13**、LibreOffice **26.8.3.1**、FFmpeg **7.1.5**、Codex CLI **0.171.0**、Grok Build **1.0.89**、ZCode CLI **0.17.1**、MiniMax Code CLI **0.8.2** 和 PptxGenJS **4.0.1**。这些版本描述该次已验证构建；每次重建以安装后的 RPM 清单和 `panda-tools inventory` 为准，系统软件源更新可能改变 RPM 版本。

配方从审核后的 seed 复制可移植的 Node/Bun/Harness 二进制和字体数据，再安装 Rocky RPM，并在 Rocky 上重新编译应用原生模块。系统依赖来自 Rocky/EPEL/CRB，视频编码使用校验过摘要的 RPM Fusion free 仓库安装包，LibreOffice 使用校验过摘要的官方 RPM 归档。Debian 原生 `node_modules` 不会复制到 Rocky。

## 维护输入清单

<div className="base-image-table">

| 文件                                                                  | 维护职责                                                             |
| --------------------------------------------------------------------- | -------------------------------------------------------------------- |
| `scripts/build/creative-tools/manifest.json`                          | 能力 profile、已审核插件/profile 声明、区域字体及 Rocky 系统包映射。 |
| `scripts/build/creative-tools/package.json` 与 `bun.lock`             | 创作 Node 工具的准确版本和解析后的依赖图。                           |
| `scripts/build/creative-tools/requirements.in` 与 `requirements.lock` | 审核后的 Python 根依赖与带包哈希的完整依赖图。                       |
| `scripts/build/creative-tools/sources.lock.json`                      | 官方 Office 归档、RPM 仓库安装包的地址和校验值。                     |
| `scripts/build/harness-engines.lock.json`                             | Harness seed 中 Codex/Grok 的审核版本、校验值及许可输入。            |
| `scripts/build/Dockerfile.rocky-bases`                                | 共用创作层和分开的应用构建/生产依赖阶段。                            |

</div>

新增插件依赖可执行程序或语言库时，需要更新这些维护输入、对应 profile 和平台包映射，审查许可，刷新相应依赖锁，然后重建两种基础镜像。仅在运行容器或任务临时目录安装，不能维护下次镜像。未知 profile、缺失平台映射、Node/Python 声明不一致会阻止构建；插件输入不能选择任意执行镜像，也不能向构建器提供安装命令。

配套的 Rocky 构建和运行基础镜像包含经过审核的创作工具链和 ZCode 3.18.2 的无界面 CLI。发布制品包含锁定的 CLI 文件和上游许可声明。Provider 凭据由用户在运行时提供。重建创作基础镜像后，先按 [ZCode 镜像构建步骤](https://github.com/hiforce/panda-force-free/blob/v0.2.3/deploy/harness/README.md#rebuild-the-rocky-base-images-with-zcode) 派生构建和运行两份镜像，再选用新摘要。

## 构建并选用 Rocky 基础镜像

普通安装拉取应用镜像，普通源码构建自动拉取公开基础镜像。修改过审核的工具输入后才需要重建基础镜像；请在配套源码的干净目录中准备 Docker、Node.js 和 Bun：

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

离线探测实际生成可编辑幻灯片、转换 PDF 与预览、检查中文文字，验证文档/表格/图像/研究工具、网页截图和 H.264 视频。它不需要模型账户；真实引擎推理由另外明确配置的联调检查负责。

直接使用 `docker build` 时分别传入 `--build-arg BUILD_BASE=...` 和 `--build-arg RUNTIME_BASE=...`。应用会检查依赖兼容性及创作输入摘要是否配套。仅修改应用版本可以复用同一对已验证基础镜像。发布到自有仓库后选用不可变摘要，并保留上一对镜像用于回退。

构建器支持 `--rocky-image`、`--seed-image`、`--npm-registry` 覆盖，以及 `always`、`if-not-present`、`never` 拉取策略；`never` 要求上游镜像已存在于本地。Docker 登录与部署拉取凭据独立管理，凭据留在源码、构建参数和镜像层之外。普通安装从应用源站提供静态资源，可选 CDN 使用管理员自己的配置。

## 安装前先查找现有工具

在**实际执行任务的环境**中运行：

```bash
panda-tools doctor
panda-tools fonts
panda-tools inventory
panda-tools resolve pptxgenjs
```

Node 创作工具位于 `/opt/panda-creative/node/node_modules`，Python 虚拟环境位于 `/opt/panda-creative/python`。CommonJS 可使用已配置的 `NODE_PATH`；ESM 使用 `createRequire`，或导入 `panda-tools resolve` 返回的绝对入口。工作目录不同可能导致模块解析失败，此时包可能已经安装。并发 LibreOffice 转换分别使用独立、可写的 `-env:UserInstallation=file:///...` 目录。

容器镜像不会向外部 SSH 宿主机或共享 Codex 守护进程安装工具。先确认选定 Harness 的实际执行位置，再使用该清单；认证与账户目录继续使用运维管理的持久化存储。

## 每月刷新

1. 用 `harness-engines.mjs refresh` 解析并审核 Harness 更新，按[构建说明中的月度 Harness 流程](building.md#每月更新-harness-引擎)构建 seed，验证后按摘要选用。
2. 使用 `node scripts/build/refresh-creative-tools.mjs --uv /path/to/reviewed/uv` 刷新创作依赖锁。当前审核过的 Python 解析器为 **uv 0.13.9**；刷新工具解析 Node、带哈希的 Python 包和最新官方稳定 Office 归档，`--office-version` 可指定明确审核的 Office 版本。
3. 审查变更与许可，验证 profile，在上述构建命令中加入 `--refresh-system --pull-policy always`；seed 变化时传入审核后的 `--seed-image`。
4. 核对两种镜像的实际清单、CLI/协议兼容、离线创作输出、应用打包/启动及受影响流程，记录实际 RPM、校验值和镜像摘要。
5. 向选定仓库发布新的不可变配套镜像，更新应用选择参数，逐个发布应用。凭据与旧版回退镜像单独保留。

这是可维护的手动流程。应用启动和创作任务不会自动升级工具，源码也没有安装月度后台调度。可选的旧版 Debian 基础镜像配方见[源码构建](building.md)，可选静态资源分发见[CDN 构建](cdn-build.md)。

发行版基础镜像通过 `scripts/build/Dockerfile.minimax-bases` 和 `scripts/build/minimax-tools/` 的锁定清单加入 MiniMax Code。Linux SQLite 绑定使用已校验的 Node 头文件和锁定源码编译。
