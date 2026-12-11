---
title: 升级 PandaForce
---

使用公开的 **`hiforceai/panda-force:0.2.21`** 镜像与配套配置进行升级。升级前请先阅读 [发行说明](https://github.com/hiforce/panda-force-free/blob/main/panda-docs/docs/releases.md#0220)；首次部署请参阅 [安装指南](installation.md)。

## 升级前准备

- **做好备份：** 按 [存储指南](storage.md) 备份应用状态、SQLite/MySQL 数据库、模型账号卷、工作区和附件。Grok 账号由原持有者统一备份，切勿将轮换中的 Refresh Token 复制到多份独立目录。
- **保留项目与卷名：** 保持原有的 Compose 项目名、`.env`、命名卷与管理员配置。
- **检查镜像覆盖：** 检查 `.env` 与终端环境变量中是否残留旧的 `PANDA_FORCE_IMAGE`，将其更新为 `hiforceai/panda-force:0.2.21`（或自有仓库对应标签）。
- **保留回滚条件：** 保留上一版镜像摘要及配套数据库备份，以便在需要时安全回退。

## 升级标准安装

在原有安装目录下执行：

```bash
docker compose config --images
docker compose pull panda-force
docker compose up -d --no-build
docker compose logs --tail 100 panda-force
```

重建容器前先核对目标镜像；切勿通过删除数据卷来排查登录或启动异常。

## 升级带 Grok 账户续期的安装

拉取与重启时保持相同的 Grok 叠加文件，使应用与账户辅助服务同步升级：

```bash
docker compose -f docker-compose.yml -f deploy/harness/docker-compose.grok.yml config --images
docker compose -f docker-compose.yml -f deploy/harness/docker-compose.grok.yml pull
docker compose -f docker-compose.yml -f deploy/harness/docker-compose.grok.yml up -d --no-build
```

保留原有的 Grok 账户卷与 socket 卷。若模型服务提示重新登录，或需在运行实例清单中新增引擎，请参考 [Harness Runtime 配置指南](harness-runtimes.md)。

## 升级后核对

使用原有管理员登录，确认项目列表、已保存文档与工作区文件正常，再进入 **设置 → Harness Runtime** 点击 **检查连接**（可按需点击 **hi** 发送小型实测请求）。

维护自建镜像请参阅 [开发容器](building.md#development-container)；源码快照发布流程见 [维护者指南](https://github.com/hiforce/panda-force-free/blob/main/panda-docs/docs/releases.md#maintainer-source-snapshots)。
