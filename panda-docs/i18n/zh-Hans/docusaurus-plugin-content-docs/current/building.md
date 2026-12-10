---
title: 编译源码与基础镜像
---

PandaForce `0.2.20` 默认基于公开的 **Rocky Linux 9 创作构建/运行基础镜像对**（`rocky9-20261210`，`linux/amd64`），预装五种 Harness CLI、Miniforge3/Conda 以及完整创作工具链。完整清单、自建 CI 流程与私有仓库覆盖见 [基础镜像的内容与用途](base-images.md)。

## 从源码运行 {#run-from-source}

本地源码开发需要 Bun 1.4.2、Node.js 22+、Git、Python 3 和 C++ 编译工具链，并建议将模型账号与应用状态保存在代码目录之外：

```bash
bun install --frozen-lockfile
npm rebuild node-pty --build-from-source
npm install -g @openai/codex@0.171.0
codex login --device-auth
bun run start
```

## 开发容器 {#development-container}

如需定制应用，指定本地开发标签并从当前源码构建：

```bash
export PANDA_FORCE_IMAGE=panda-force:source
docker compose -f docker-compose.yml -f docker-compose.build.yml build panda-force
docker compose -f docker-compose.yml -f docker-compose.build.yml up -d --no-build
```

后续命令请保持相同的 `PANDA_FORCE_IMAGE`。如需同时启用 Grok 托管续期服务，叠加全部三个 Compose 文件：

```bash
docker compose -f docker-compose.yml -f docker-compose.build.yml \
  -f deploy/harness/docker-compose.grok.yml up -d --no-build
docker compose -f docker-compose.yml -f docker-compose.build.yml \
  -f deploy/harness/docker-compose.grok.yml \
  run --rm grok-auth grok --no-auto-update login --device-auth
```

重建时请保留原有账户和工作区卷。默认容器打包仅执行编译与启动校验，源码和行为测试请独立运行。如需切换私有仓库，可通过 `PANDA_FORCE_BUILD_BASE` / `PANDA_FORCE_RUNTIME_BASE`（或 `BUILD_BASE` / `RUNTIME_BASE`）覆盖基础镜像。

## 自行构建基础镜像

修改审核过的工具锁后，请在干净源码目录按 [构建并选用 Rocky 基础镜像](base-images.md#构建并选用-rocky-基础镜像) 重建并验证基础镜像。

旧版 Debian 配方（**核心依赖 → 媒体层 → Harness 引擎层**）仅保留作旧环境兼容与 Rocky 构筑器的 Debian seed（完整命令见 [英文开发指南](https://github.com/hiforce/panda-force-free/blob/main/panda-docs/docs/building.md#build-your-own-base-images)）。刷新 Rocky seed 时，`--seed-image` 必须传入已验证的 Debian 引擎构建镜像。

## 每月更新 Harness 引擎

月度维护窗口内，先刷新并审核 `scripts/build/harness-engines.lock.json`，再重建 Debian seed：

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

在无凭据的临时容器中验证 CLI 版本与协议初始化后，按 [每月刷新](base-images.md#每月刷新) 重建 Rocky 创作、Harness 与 Conda 层，并同步更新 `scripts/build/base-images.json`、Dockerfile 与 Compose 引用。引擎清单位于 `/opt/panda-harness/engines.json`，Grok 许可位于 `/opt/panda-harness/licenses/grok-LICENSE`。

## 源码校验与帮助站构建

- **代码与测试校验：** 执行 `bun install --frozen-lockfile` 与 `npm rebuild node-pty --build-from-source` 后，可按需运行 `bun run check` 或各类单元/集成/浏览器套件（浏览器测试需安装 Playwright Chromium 与 WebKit）；完整验证使用 `bun run verify`。
- **更新 README 与 Bot 截图：** 构建前端资源后运行 `bun scripts/release/capture-readme.mjs` 与 `bun scripts/release/capture-bot-usecase.mjs`（默认输出至 `panda-docs/static/img`，使用虚构演示数据，无需模型账号）。
- **构建帮助文档站：** 需要 **Node.js 22+**，进入 `panda-docs` 后运行：

```bash
cd panda-docs
bun install --frozen-lockfile
bun run build
bun run serve
```
