---
title: 状态、文件与备份
---

源码运行时，PandaForce 默认将应用状态保存在 `$HOME/.panda-force`；容器环境中位于 `/var/lib/panda-force`。应用配置、日志与业务数据库均与项目工作区、模型引擎状态彼此隔离。

- **业务数据库：** 选择 SQLite 时，数据保存在应用状态目录的 `data/projects.sqlite`；切换为 MySQL 后，业务记录迁移至 MySQL，工作区文件与模型状态仍保留在各自数据卷中。
- **对话框上传：** 本地上传文件默认存入当前工作目录（`<working-directory>/attachments/`）；未传递工作目录的旧客户端继续使用 `$CODEX_HOME/panda-force-uploads`（或 `PANDA_FORCE_ATTACHMENT_ROOT`）。

## 附件工作目录

所有共享工作区均采用统一目录结构：

```text
<working-directory>/attachments/
  input/<upload-id>/<original-filename>
  work/<session-id>/
  output/<session-id>/
```

- **隔离与持久化：** 独立的上传 ID 可避免文件名冲突，处理目录与输出目录按会话隔离；会话结束后文件仍保留在工作区卷中，不会自动清理。
- **路径一致性：** Web 服务与模型引擎必须通过**完全相同的绝对路径**访问同一份持久化存储。应用会在 `attachments/.panda-attachments.json` 写入校验标记，用于识别挂载不一致。
- **交付边界：** 容器私有路径、仅宿主机可见的 `/mnt/data` 与 `/tmp` 不能作为交付路径；外部工具产物需先复制到 `attachments/output/<session-id>/` 再提供链接。系统会拒绝指向配置根目录之外的路径和符号链接附件目录。

## 为创作原件配置 S3

管理员可在 **设置 → 存储** 中，为新生成的图片、视频、幻灯片、网页等创作原件选择本地存储或 **S3 兼容对象存储**。

### 配置与凭据

- 勾选需要路由至 S3 的内容类型，再填写 bucket、region、可选对象前缀及访问凭据（支持自定义根 endpoint 与 path-style；endpoint 留空时默认使用对应区域的 AWS S3）。
- 默认使用本地存储。切换连接不会迁移已有文件，旧原件保持原保存位置；如需轮换旧连接密钥，可使用对应的凭据修复表单。
- Secret Key 仅保存在服务端（留空即保留已有密钥）。所配置账号需具备读、写及清理权限；若 bucket 开启版本控制，还需具备访问应用所写对象版本的权限。

### 访问、临时签名链接与分享

- 预览和下载会先校验应用登录与项目权限，随后将浏览器重定向至**临时签名直链**（本地计算签名，最长复用 24 小时），使原件流量直接从对象存储传至浏览器。因此所配置的 S3 endpoint 必须能被用户浏览器直接访问。
- 缩略图仍由 PandaForce 自动生成并提供，无需在 bucket 侧额外配置图片处理规则。
- 在文件查看器点击 **获取图片链接** 或 **获取文件链接**，可复制带明确到期提示（最长 24 小时）的分享直链。持有该链接的人在过期前（或原件被永久删除清理前）均可访问。

### 回收站、彻底删除与备份

- 移入 **回收站** 会保留 S3 原件以便随时恢复；执行 **彻底删除** 则会登记不可撤销的清理任务并持久化重试，确保清理已知对象版本。
- 原件存储配置、凭据记录与清理日志保存在 `<PANDA_FORCE_HOME>/original-storage`（可用 `PANDA_FORCE_ORIGINAL_STORAGE_PARENT` 调整父目录）。该配置与静态 CDN、会话附件存储相互独立；备份时请同时备份应用元数据与 S3 对象。

## 受管理的项目目录

| 配置项 | 默认值 | 用途 |
| --- | --- | --- |
| `PANDA_FORCE_PROJECTS_ROOT` | `<PANDA_FORCE_HOME>/projects`（Compose：`/home/codex/workspace/projects`） | 存放各 `<project-code>/` 项目目录的根目录。 |
| `PANDA_FORCE_ALLOW_EXTERNAL_DIRECTORIES` | `true` | 设为 `false` 时，将浏览器目录与会话浏览范围限制在 `PANDA_FORCE_PROJECTS_ROOT` 内。 |

- `PANDA_FORCE_PROJECTS_ROOT` 是**容器内路径**，必须挂载持久化存储；共享宿主机引擎要求宿主机与容器路径完全一致。
- 禁用外部目录仅限制浏览器可见范围（修改后需重启并刷新），命令执行权限仍受底层引擎规则约束。

## 数据卷与备份

标准 Compose 服务 `panda-force`（`hiforceai/panda-force:0.2.21`）使用三个命名卷（带 Compose 项目名前缀）：

- `panda-force-state` — 应用配置、日志、原件存储元数据及 SQLite 数据库
- `panda-force-model-state` — Codex 配置与会话状态
- `panda-force-workspace` — 受管理的项目与工作区文件

启用 Grok 叠加配置时，会额外创建私有 Grok 账户卷（由 `grok-auth` 持有）与 socket 卷（仅通信状态，不能替代账户备份）。

- **复用已有卷：** 通过 `PANDA_FORCE_STATE_VOLUME_NAME`、`PANDA_FORCE_MODEL_VOLUME_NAME`、`PANDA_FORCE_WORKSPACE_VOLUME_NAME` 指定实际卷名。
- **改用宿主机目录绑定：** 设置 `PANDA_FORCE_HOME_HOST`、`PANDA_FORCE_MODEL_HOME_HOST`、`PANDA_FORCE_WORKSPACE_HOST`。
- **安全备份：** 请分别备份业务数据库（SQLite 在线备份或停服复制完整数据目录含 WAL/SHM；MySQL 按常规导出）、模型状态卷与工作区卷。`docker compose down` 会保留命名卷，而 `docker compose down --volumes` 会一并删除数据卷。

日志同时输出至标准输出与滚动日志文件；反馈问题前请先脱敏敏感信息。升级前请参阅 [升级指南](updates.md)。
