import { CLI_COMMANDS } from "./commands.js";
import { CLI_LOCAL_USAGE, cliCommandUsage } from "./usage.js";
import { CLI_VERSION } from "./version.js";
const escape = (text: string) =>
  text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
const commandGroups = [
  ["CLI 与系统", ["register", "auth", "doctor", "guide", "help", "version", "system", "integrations", "mcp", "media"]],
  ["技能", ["skills"]],
  ["助理管理与调用", ["assistants"]],
  ["项目与工作区", ["projects", "workspace"]],
  ["文档、来源与材料", ["spaces", "documents", "sources", "assets"]],
  ["搜索、知识与记忆", ["search", "knowledge", "memory"]],
  ["创作与模板", ["creations", "templates"]],
  ["会话、任务与产物", ["sessions", "jobs", "artifacts"]],
  ["构建与发布", ["builds", "publish"]],
] as const;
function commandReference() {
  return commandGroups
    .map(([label, roots]) => {
      const matches = (command: string) => roots.some((root) => command === root || command.startsWith(root + " "));
      const local = CLI_LOCAL_USAGE.filter(({ name }) => matches(name))
        .map(({ usage, summary }) => `<li><code>${escape(usage[0]!)}</code> ${escape(summary)}</li>`)
        .join("");
      const remote = CLI_COMMANDS.filter((spec) => matches(spec.words.join(" ")))
        .map((spec) => {
          const usage = cliCommandUsage(spec)
            .map((line) => `<li><code>${escape(line)}</code></li>`)
            .join("");
          const notes =
            "legacyProject" in spec
              ? "<p>Existing scripts may pass <code>--project PROJECT</code>. The catalog is shared.</p>"
              : "";
          return `<article class="command"><h4><code>${escape(spec.words.join(" "))}</code></h4><p>${escape(spec.summary)}</p><dl><dt>Capability</dt><dd><code>${escape("capability" in spec ? spec.capability : "Registered client")}</code></dd>${"semanticCapability" in spec ? `<dt>Semantic and hybrid search</dt><dd><code>${escape(spec.semanticCapability)}</code></dd>` : ""}</dl><ul>${usage}</ul>${notes}</article>`;
        })
        .join("");
      return `<h3 lang="zh-CN">${escape(label)}</h3>${local ? "<ul>" + local + "</ul>" : ""}${remote}`;
    })
    .join("");
}
/** The command reference uses the same installed registry as CLI parsing and MCP discovery. */
export function pandaCliManual() {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Panda CLI ${CLI_VERSION}</title><style>body{margin:0;background:#f4f6f8;color:#203044;font:15px/1.7 system-ui,sans-serif}main{max-width:1000px;margin:auto;padding:36px 24px}section{background:white;border:1px solid #dbe2e9;border-radius:12px;padding:24px;margin:20px 0}pre{overflow:auto;padding:16px;background:#f0f3f7;border-radius:8px}code{overflow-wrap:anywhere}h1{font-size:30px;line-height:1.3}h2{font-size:21px}a{color:#087e90}li{margin:8px 0}.command{border-top:1px solid #dbe2e9;padding:16px 0}@media(max-width:600px){main{padding:20px 16px}section{padding:18px}}</style></head><body><main><h1>Panda CLI</h1><p>Version ${CLI_VERSION} · Protocol 1 · Node.js 22 or later</p><nav><a href="#quickstart" lang="zh-CN">中文使用指导</a> · <a href="#reference">Command reference</a></nav>
<section id="quickstart" lang="zh-CN"><h2>中文使用指导</h2>
<h3>安装与选择实例</h3><p>本地安装需要 Node.js 22 或以上版本。可安装同版本 npm 包，也可解压 ZIP 并校验 <code>SHA256SUMS</code>。Docker Compose 用户可以直接在 Panda 容器中运行 <code>panda</code>。</p>
<pre>npm install --global ./hiforceai-panda-cli-${CLI_VERSION}.tgz
panda --version
panda guide --format html &gt; panda-cli-guide.html</pre>
<p>已配置的终端直接使用保存的连接。<code>--profile NAME</code> 可选，用于临时指定另一个连接。</p>
<pre>panda doctor --json
panda projects list --json
panda system capabilities --project PROJECT --json</pre>
<p>首次连接时，在 Panda 的「设置 → 访问」创建 CLI 客户端，选择项目范围和能力。把 API Key 存入私有文件，再配置连接。</p>
<pre>panda auth setup --base-url https://panda.example.com --api-key-stdin &lt; "$HOME/.secrets/panda.key"</pre>
<p>普通 CLI Key、Bot 任务 Key 和底层 Harness 登录分别管理。工作站和 CI 先准备私有注册目录，然后由 CI 密钥存储传入 <code>PANDA_API_KEY</code>。Bot 任务可单独使用 <code>PANDA_ASSISTANT_API_KEY</code>，配合 <code>--base-url</code> 和 <code>--assistant</code>。项目撤权后，原 Key 的可访问范围会随之收缩。Key 泄漏时，在 Panda 端撤销，再用新 Key 配置连接。</p>
<h3>系统、技能与模板</h3><pre>panda system runtimes list --json
panda system runtimes check --runtime RUNTIME --json
panda system storage status --json
panda system database status --json
panda system users list --json
panda system clients list --json
panda skills list --json
panda skills review --file skill.json --json
panda templates review --file template.json --json</pre>
<p>诊断需要管理员权限。运行实例探测检查握手与能力，模型调用另由会话或创作命令发起。启用或停用已有实例需要运行实例列表返回的 revision。默认实例应先在设置里完成切换。包安装用相同文件、文件名与审核结果，技能审批记录含 <code>id</code>、<code>expectedRevision</code>、<code>reviewHash</code>、<code>selected</code>、<code>capabilities</code>，并包在 <code>approval</code> 字段里。模板审批记录按审核返回的选择填入 <code>approval</code>。冲突时重新审核包与权限。导出用包 ID、版本及审核摘要，CLI 另校验传输摘要。</p>
<h3>助理管理与任务调用</h3><pre>panda assistants list --json
panda assistants read --id ASSISTANT --json
panda assistants keys issue --id ASSISTANT --name automation --days 30 --out "$HOME/.secrets/bot.key" --json
panda assistants auth setup --base-url https://panda.example.com --assistant BOT_CODE --api-key-stdin &lt; "$HOME/.secrets/bot.key"
panda assistants tasks submit --input task.json --request-id ITEM-001-v1 --json
panda assistants tasks wait --id TASK --seconds 20 --json
panda assistants tasks result --id TASK --json</pre>
<p><code>task.json</code> 可以用 <code>{"externalTaskId":"ITEM-001","instructions":"提取一份摘要","input":{"text":"示例材料","images":[]}}</code>。提交回执的 <code>task.id</code> 用于状态、结果、等待和取消。超时后用同一请求 ID 和相同输入恢复同一任务。回调结果待核对时先检查任务和外部回执。签发 Key 时 CLI 把密钥写到新建的私有文件，响应丢失后通过 <code>assistants keys list</code> 核对并撤销遗留 Key。</p>
<h3>项目、文档与工作区</h3><pre>panda projects list --json
panda projects members list --project PROJECT --json
panda documents list --project PROJECT --json
panda documents create --input create-document.json --json
panda documents update --input update-draft.json --json
panda documents save --input save-draft.json --json
panda documents export --project PROJECT --id DOC --source-version REVISION_UUID --format markdown --json
panda workspace files list --project PROJECT --json
panda workspace files read --project PROJECT --path README.md --format metadata --json
panda workspace files download --project PROJECT --path README.md --sha256 DIGEST --out ./README.saved.md --json</pre>
<p><code>--input</code> 提供完整命令参数，内层 <code>payload</code> 传领域数据。创建文档示例为 <code>{"project":"PROJECT","requestId":"OPERATION_UUID","payload":{"title":"示例","locale":"zh-CN","treeVersion":0}}</code>。已有项目先从 <code>documents list</code> 取 treeVersion。创建回执中的 <code>draft</code> 提供初始草稿版本。更新用 <code>payload.version</code>、<code>payload.baseRevisionId</code> 和 <code>payload.working</code>，保存用更新回执里的 draftVersion 和起始 revisionId。富文本文档在 <code>working.body</code> 中提供完整的富文本结构，例如 <code>{"schema":1,"format":"richtext","document":{"type":"doc","content":[{"type":"paragraph","content":[{"type":"text","text":"示例正文"}]}]}}</code>。每个操作使用自己的 UUID，重试复用原 UUID。<code>projects list</code> 的 revision 用于项目创建、更新及关联，项目成员列表返回独立授权 revision。</p>
<p>从本地导入时用 <code>panda sources ingest --project PROJECT --file report.html --input metadata.json</code>。本地文件的 <code>metadata.json</code> 示例为 <code>{"id":"c-UUID","operationId":"OPERATION_UUID","kind":"web","title":"示例报告","locale":"zh-CN"}</code>。新材料的 ID 由 <code>c-</code> 加 UUID 组成。另可提交已保存资产的 <code>sourceProject</code>、<code>asset</code>、<code>version</code>，或已配置来源的 <code>connection</code>、<code>connectionVersion</code>、相对 <code>path</code> 和 <code>sha256</code>。连接导入同时提供内容类型、标题和语言。输入必须指向所选项目的授权来源。输出文件已存在时换一个路径，下载会核对长度与摘要。</p>
<h3>搜索、知识、记忆与创作</h3><pre>panda knowledge rules list --project PROJECT --json
panda memory graph --project PROJECT --json
panda memory preferences read --project PROJECT --json
panda creations options --project PROJECT --json
panda creations start --input creation.json --json
panda jobs wait --project PROJECT --kind creation --id JOB --json
panda jobs artifacts --project PROJECT --kind creation --id JOB --json</pre>
<p>创作参数中的 <code>payload</code> 含当前 treeVersion、parentId、locale、prompt、profileId 和 selections。使用 <code>creations options</code> 核对可用运行实例及输出类型。任务问询用 <code>creations read</code> 查 question ID，然后用 <code>creations answer</code>。续写使用新操作 UUID，重复同一次提交使用原 UUID。任务等待超时后继续检查原任务。知识任务另有生成、编辑和批准权限。记忆配置更新须传当前 revision 和目标作用域，设置保存仍使用现有项目或会话策略。</p>
<h3>会话和交接</h3><pre>panda sessions list --project PROJECT --json
panda sessions create --project PROJECT --runtime RUNTIME --request-id OPERATION_UUID --json
panda sessions send --input turn.json --json
panda sessions watch --project PROJECT --id SESSION --after REVISION --seconds 20 --json
panda sessions steer --input supplement.json --json
panda sessions switch --project PROJECT --id SESSION --runtime TARGET --revision REVISION --json</pre>
<p>发送文件示例为 <code>{"project":"PROJECT","id":"SESSION","requestId":"OPERATION_UUID","payload":{"text":"请整理材料"}}</code>。补充消息另传 <code>turn</code>，取当前活跃轮的 ID。返回回执后按原轮继续观察。观察命令返回最近窗口和新的 <code>after</code>，客户端按消息 ID 更新窗口。退出等待会保留服务端任务。切换需同一会话的当前 revision 和可用工作目录。已关联的会话解除项目归属时保留源历史。活动轮或依赖原项目记忆的会话会拒绝解除。</p>
<h3>构建、网站发布和 X</h3><pre>panda builds start --input build.json --json
panda builds read --project PROJECT --id BUILD --json
panda builds logs --project PROJECT --id BUILD --json
panda publish website prepare --input website-plan.json --json
panda publish website commit --project PROJECT --id PLAN --fingerprint REVIEWED_HASH --json
panda publish x-post prepare --input post-plan.json --json
panda publish x-article draft --input draft-plan.json --json</pre>
<p>构建输入包含精确的文档空间和 spaceVersion。网站计划冻结构建和目标 version，检查后用 fingerprint 提交。X Thread 沿用 X Post。X Article 先准备并提交草稿，草稿成功后用 <code>publish x-article prepare</code> 取得正式发布计划，再提交其审核摘要。X 提交在 <code>payload</code> 中显式确认平台成本与资格。写入结果不确定时先查 status，再用 reconcile 的 inspect 核对现有远端结果。采用证据需要单独传入 evidenceId 并明确同意。</p>
<h3>自动化与恢复</h3><p>用 <code>--json</code> 获取稳定机器输出。stdout 输出结果，stderr 输出错误。退出码 3 表示认证失败，4 表示权限不足，5 表示资源版本或审核发生冲突，6 表示超限，7 表示依赖尚未就绪。重试前先判断操作是否已经受理，避免更换请求 ID 导致重复工作。对读请求遇到暂时不可用可退避重试。对写入保持原 requestId、完整输入和回执直到任务完成。</p></section>
<section><h2>Install the CLI</h2><p>Install a supplied npm tarball with <code>npm install --global ./hiforceai-panda-cli-${CLI_VERSION}.tgz</code>, then run <code>panda --version</code>. The package has the name <code>@hiforceai/panda-cli</code> for registry distribution.</p><p>The Panda application image includes <code>panda</code>. For a standalone workstation, extract the versioned <code>panda-cli-${CLI_VERSION}.zip</code> package, open its <code>README.html</code>, and check <code>SHA256SUMS</code>. The CLI is JavaScript and requires Node.js 22 or later; it has no additional npm runtime installation. The archive contains no registration, key, project documents or credentials.</p><pre>node --version
node bin/panda.mjs --help
mkdir -p "$HOME/.local/bin"
install -m 0755 bin/panda.mjs "$HOME/.local/bin/panda"
export PATH="$HOME/.local/bin:$PATH"
panda --version</pre><p>Run these commands from the extracted package directory. On Windows, use <code>node .\\bin\\panda.mjs</code> with the same arguments, or create a local launcher. For a standard single-server Compose installation, creating the administrator also provisions the embedded CLI with a private read-only media profile. Verify it with <code>docker compose exec panda-force panda doctor --json</code>. On a remote workstation, run the connection setup below after installing. To build an archive from the matching source, run <code>bun run package:cli</code>.</p></section>
<section><h2>Saved connection and first-time setup</h2><p>If this terminal is already configured, run <code>panda doctor --json</code>, then use the commands in this guide. Enter <code>--profile NAME</code> only to select a different saved connection for one command.</p><p>In Panda Settings → Access, copy your member ID to request a project grant. An installation administrator can allow reading/search, allow knowledge workflows, or block a project. Removing an override restores the installation default; it does not always deny access on a shared installation. Project membership and client capabilities are checked separately on every request. A previously issued key cannot bypass revoked project membership. These grants cover search, knowledge workflows and registered clients; they do not change the installation’s workspace or native session sharing policy.</p><p>In Settings → Access, choose All accessible projects to include current and future projects as your account gains access, or select specific projects. Key options control permissions, client type and expiry. Every command rechecks the account's current project access. Save the one-time API key in a private file. The server stores only a key digest. Configure a remote installation with its HTTPS address and key.</p><pre>panda auth setup --base-url https://panda.example.com --api-key-stdin &lt; "$HOME/.secrets/panda.key"
panda auth status --json
panda doctor --json</pre><p>The key input file must be private. Do not paste keys into conversations, command arguments, URLs or project files. The CLI stores registration and credentials under <code>~/.panda-force/cli/</code> with private permissions. <code>PANDA_CLI_HOME</code> selects another private directory outside the working project; <code>PANDA_API_KEY</code> may supply the key, but still requires the registration file. HTTPS is required except for loopback development. The registration file workflow remains available for older servers.</p><pre>panda register --file registration.json
panda auth login --api-key-stdin &lt; "$HOME/.secrets/panda.key"</pre><p>Each request validates client, key, owner, expiry, revocation, capability and project scope. Cookie or browser authorization does not replace CLI authentication. Redirects are rejected. The CLI never retries mutations automatically. Revocation prevents new operations and content responses; an operation already accepted by the service may finish. After an uncertain write, inspect its stable task or operation ID. If one-time key delivery was interrupted, revoke that registration in Panda and issue another key. Register the replacement under a new profile name, then explicitly update your agent or MCP profile. A profile cannot silently change its server, client ID or client type; existing profiles remain available until you migrate and log out.</p></section>
<section><h2>Find projects and check access</h2><pre>panda system status --json
panda projects list --json
panda projects read --project PROJECT --json
panda system capabilities --project PROJECT --json
panda system runtimes list --json</pre><p>Use a project ID for commands that operate on that project. The skills and templates catalogs are shared within the instance. Capabilities show the commands allowed by this key and the selected project scope. Runtime listing requires the runtime-read grant and shows cached metadata. It does not contact a model provider. If an older instance returns an unknown-command error, use <code>auth status</code> and the existing commands while the server is upgraded.</p></section>
<section><h2>Find skills, creative results and sessions</h2><pre>panda skills list --json
panda skills read --id CATALOG_ID --source-version VERSION --json
panda templates list --json
panda assistants list --json
panda creations options --project PROJECT --json
panda creations list --project PROJECT --state running --json
panda sessions list --project PROJECT --json
panda sessions messages --project PROJECT --id SESSION --json</pre><p>Use the exact IDs from each list response. Template and skill references can include registry and version segments. Assistants require access to the personal workspace. Session listing, metadata and message history follow current session visibility. For any list with a cursor, keep its original filters and pass the returned <code>nextCursor</code> as <code>--cursor</code>; stop at null.</p></section>
<section><h2>Wait for a job and download its result</h2><pre>panda jobs list --project PROJECT --kind creation --json
panda jobs wait --project PROJECT --kind creation --id JOB --seconds 20 --json
panda jobs artifacts --project PROJECT --kind creation --id JOB --json
panda assets read --project PROJECT --id ASSET --json
panda artifacts download --project PROJECT --id ASSET --version VERSION --out ./result.pdf --json</pre><p>Use <code>creation</code> or <code>knowledge</code> for the job kind. The key also needs permission to read the underlying creation or knowledge job. A successful wait may return a running job when its wait window expires. Check <code>state</code> and <code>waitTimedOut</code> before waiting again. If the job needs an answer or review, read the task and complete that action. For a saved asset result, use the exact asset version. The downloader verifies length and SHA-256 before writing the final file. A version conflict requires inspecting the current asset and choosing an output path that does not yet exist.</p></section>
<section><h2>Inspect builds and publication</h2><pre>panda builds list --project PROJECT --space SPACE --json
panda builds read --project PROJECT --id BUILD --json
panda publish targets list --project PROJECT --json
panda publish website status --project PROJECT --id RELEASE --json
panda publish x-post status --project PROJECT --id POST_TASK --json
panda publish x-article status --project PROJECT --id ARTICLE_TASK --stage draft --json</pre><p>Find a website's space using <code>spaces list</code>. Supply the matching website, X Post or X Article task ID. A thread is an X Post composition. X Article uses distinct draft and publish stages. These inspection commands do not send content or start a build.</p></section>
<section><h2>Read and search</h2><pre>panda documents list --project personal --json
panda documents read --project PROJECT --id DOCUMENT --json
panda search query --project PROJECT --query "storage retries" --mode text --json
panda search status --project PROJECT --json
panda search query --project PROJECT --query "durable storage decisions" --mode semantic --json
panda search query --project PROJECT --query "durable storage decisions" --mode hybrid --json
panda knowledge records read --project PROJECT --id KNOWLEDGE_RECORD --json</pre><p>Document commands return saved versions. List without a space reads the main document tree; use <code>spaces list</code> and <code>--space</code> for a publication space. List pages return <code>nextOffset</code>; search returns its own cursor. Use the active user search source; administrative source diagnostics are not exposed through the client key.</p><p>Text is the default and preserves the CLI 1.0 contract. Semantic and hybrid queries also require the explicit <code>knowledge:records:read</code> capability and a configured vector source. Existing keys are not upgraded automatically. Request a new scoped client registration when adding this permission. A key with <code>knowledge:records:read</code> can read approved records; it does not grant access to another user's task, document reads, approval or search by itself.</p><p><code>knowledge list --project PROJECT --json</code> returns your private task history as <code>tasks</code> and <code>nextCursor</code>. Pass the returned value unchanged as <code>--cursor CURSOR</code> to read older tasks. Cursors belong to the same registered user and project, preserve a fixed arrival boundary across service restarts, and never grant access. Refresh without a cursor to include new tasks. Each page rechecks current permissions. Approved project records remain separate from private task history.</p><p>Saved-original search hits use <code>kind: document</code>, <code>web</code> or <code>slides</code>; approved knowledge uses <code>kind: knowledge</code>. Read a knowledge hit using <code>knowledge records read</code> with its exact record ID and project; the response contains only <code>record</code> and <code>receipt</code>. It revalidates approval, current source versions, evidence and project access. The legacy <code>knowledge read --id TASK</code> command still reads your private workflow. Record IDs and task IDs are distinct and never interchangeable. Use <code>search status</code> to wait for index readiness without a query, index creation or model call. Submit semantic/hybrid queries deliberately; do not retry them as a polling mechanism. They may call your configured embedding service.</p></section>
<section><h2>Saved originals</h2><p><code>sources list</code> and <code>sources read</code> use the same current file authority as search. Without explicit types, they select documents only. Add <code>--content-kinds web,slides</code> to select saved HTML or PPTX originals; <code>document,web,slides</code> selects all three types. These commands require <code>content:read</code> and never enable indexing, vectors, generation rules or a model task.</p><pre>panda sources list --project PROJECT --content-kinds web,slides --json
panda sources read --project PROJECT --id SOURCE --content-kinds web --source-version SAVED_VERSION --json
panda knowledge create --project PROJECT --id OPERATION_UUID --ids SOURCE --content-kinds web --purpose "Explain the saved original" --json</pre><p>Listing returns metadata, <code>head</code>, <code>nextOffset</code> and a total. Preserve the same type and text filters, pass <code>--head HEAD --offset NEXT</code> on later pages, and restart listing if the source head changed. Reading returns verified text and sections with the actual type, version and source link. HTML scripts and hidden content do not become evidence. PPTX text is organized into slide sections; the CLI does not claim to reproduce the slide layout. Raw original files and embedded media are not returned by these commands.</p><p>Use <code>--source-version</code> to reject a newer replacement rather than silently mixing versions; Run <code>panda --version</code> to report the CLI version. JSON and MCP use <code>sourceVersion</code> and an array named <code>contentKinds</code>. A native knowledge task must explicitly name its selected types. Existing document commands and requests without <code>contentKinds</code> retain their prior behavior. Knowledge remains in the dedicated task channel and requires its own review policy and permissions.</p></section>
<section><h2>Knowledge tasks</h2><pre>panda knowledge create --project PROJECT --id OPERATION_UUID --ids DOC1,DOC2 --purpose "Explain failure recovery" --json
panda knowledge status --project PROJECT --id TASK --json
panda knowledge read --project PROJECT --id TASK --json
panda knowledge answer --input answers.json --json
panda knowledge approve --project PROJECT --id TASK --revision 1 --json</pre><p>Creation returns quickly with a task ID. Keep the same operation UUID and identical input after an uncertain submission. Task IDs and operation IDs are distinct. Questions are answered using their exact question IDs. Draft editing and approval require the current review revision. Input JSON supplies the complete arguments object; it cannot be mixed with individual content flags. Use <code>panda guide --json</code> for exact schemas.</p><p>When <code>knowledge read</code> returns <code>previous.reviewRequired: true</code>, this task updates human-reviewed or manually edited knowledge. Read <code>knowledge previous --project PROJECT --id TASK --offset 0 --json</code>. Follow each <code>data.previous.next</code> offset until it is null and compare the entire saved text with the current draft. It is historical user context, not a current source fact. To approve an authorized update, pass the exact returned <code>previous.state</code> as <code>--previous-state STATE</code> together with the current <code>--revision</code>. JSON and MCP arguments use <code>previousState</code>. Reading the snapshot requires <code>knowledge:read</code> and ownership of the task; approval still requires <code>knowledge:approve</code>. Do not acknowledge on the user's behalf without authorization. The writer checks both saved files again; a later manual edit rejects the old approval. Existing automatic results without human changes can still use automatic review.</p><p>The prior JSON and readable file are preserved separately, up to 1 MiB each. Comparison responses contain at most 65,536 UTF-16 characters per page. The existing processing limit remains 512,000 characters across sources, answers and protected historical context; oversized input is rejected before starting a new task rather than truncated. Older pending updates without a protected comparison must start a new task. Completed receipts and first-time saves remain compatible.</p><p>Read, generate/edit/cancel/retry, and approve are separate capabilities. Automatic review is controlled in Panda; a CLI read key cannot enable it. Knowledge tasks use a dedicated processing channel. Completed knowledge is saved to files and local Git, with source references and review provenance. No remote publication occurs. On stale source, conflict, cancellation or exhausted budget, inspect the task rather than blindly restarting it.</p></section>
<section id="memory"><h2>Project memory</h2><p>In Settings → Access, open Key options and select Read project memory for searching and status, or Organize project memory to queue work. Organization must already be enabled for the project and the conversation must be eligible. Use the managed conversation UUID and keep the same request UUID when retrying an uncertain submission.</p><pre>panda memory search --project PROJECT --query "retention" --json
panda memory organize --project PROJECT --id CONVERSATION --days 7 --request-id REQUEST_UUID --json
panda memory status --project PROJECT --id CONVERSATION --json
panda memory cleanup status --project PROJECT --json
panda memory cleanup all --project PROJECT --revision 0 --json
panda memory cleanup apply --input review.json --json
panda memory cleanup undo --project PROJECT --revision REVISION --id BATCH --json</pre>
<p>Use the project ID and current revision returned by cleanup status. Scan checks one batch. All reviews saved project facts, keeping proposals for review. Apply accepts a JSON file with project, revision, id (pending batch ID) and payload.choices, one value per proposal in display order. Use true to accept a non-conflict, false to skip, null to retain the suggestion for later review, or the chosen fact ID for a conflict. For example:</p><pre>{"project":"PROJECT","revision":2,"id":"BATCH","payload":{"choices":[true,false]}}</pre>
<p>Use cleanup enable or disable for scheduling, stop for a running review, resume after a failed full review, dismiss with a batch ID to skip, and reindex for search. All mutations require the current revision and Organize project memory. Status needs Read project memory. Use --offset for the zero-based history page.</p><p>Use <code>--offset NEXT</code> to continue browsing search results. Search reads saved memory. Status reads the durable task. Organize queues the same background history job as the conversation inspector. It uses the project's selected Harness, model and reasoning effort.</p></section>
<section><h2>Install for Codex or Claude</h2><p>The agent skill contains instructions and command schemas, with no registration or key. Installation requires an explicit skills directory, preserves unrelated configuration and refuses to replace edited Panda files.</p><pre>panda integrations install --target codex --directory "$HOME/.agents/skills"
panda integrations install --target claude --directory "$HOME/.claude/skills"
panda integrations inspect --target codex --directory "$HOME/.agents/skills"
panda integrations uninstall --target claude --directory "$HOME/.claude/skills"</pre><p>Restart or reload the client to discover its skill. To use tools through MCP, launch <code>panda mcp serve</code> as a stdio server. The server holds the key privately; tool arguments and model context do not contain credentials. Inspect before upgrading. Unchanged older owned files can be safely uninstalled with the new CLI; install the new package afterwards. Edited files are preserved and require explicit reconciliation. Configure using the client's supported command:</p><pre>codex mcp add panda -- panda mcp serve
claude mcp add --scope user panda -- panda mcp serve</pre><p>These client commands change the selected user's client configuration. Use an isolated client home during validation. Panda skill installation itself does not change the shared Codex daemon or MCP configuration.</p><p>Official client references: <a href="https://developers.openai.com/codex/skills">Codex skills</a> · <a href="https://code.claude.com/docs/en/skills">Claude skills</a> · <a href="https://code.claude.com/docs/en/mcp">Claude MCP</a></p></section>
<section><h2>Output, errors and limits</h2><p>Remote JSON responses use <code>{schema:1, requestId, data}</code>; errors use <code>{schema:1, requestId, error:{code}}</code>. CLI command results go to stdout, diagnostics and local errors to stderr. Local setup/help output does not pretend to be a server receipt. List and search commands show Markdown bullets by default. Skill and template results include a name and a description. Set <code>PANDA_CLI_LOCALE</code> to <code>en</code>, <code>zh-CN</code>, <code>zh-HK</code> or <code>zh-TW</code> to choose the display language. Use <code>--json</code> for the full ID and the versioned machine output. <code>panda COMMAND --help</code> shows required flags and optional parameters in brackets. <code>--profile NAME</code> is optional, and the CLI uses the saved connection by default. Help and version are available without credentials. Global flags may precede the command. --timeout accepts 1–60 seconds and can shorten a client request; it does not extend a background knowledge task's budget. Machine output contains no progress animation or terminal colors.</p><p>Exit codes: 0 success; 1 unavailable; 2 invalid input or unknown command; 3 authentication required; 4 forbidden; 5 version conflict or changed index; 6 limit; 7 search configuration or index not ready. Keys may expire or be revoked at any time. An owner may have up to 100 active clients; expired and revoked registrations do not consume that quota. <code>auth logout</code> removes the local credential file; server-side revocation is separate. The server rechecks the key before returning content. Timed-out work keeps its concurrency slot until the underlying operation stops; incomplete request bodies are terminated. Project authorization completing after a registration timeout cannot issue a hidden key.</p><p>HTTP input is bounded to 1 MiB, CLI file input to 1 MiB, results to 4 MiB and individual calls to 60 seconds. A running knowledge task has its own budget and persists beyond the CLI request. Invalid or expired keys return no content. Permission failures do not disclose other users' tasks.</p></section>
<section><h2>Executors</h2><p>Grant the client the personal workspace and the relevant media capability. The installation administrator can register a reviewed CLI package by its reported fingerprint. Paste provider credentials only into a private file and redirect it into <code>--api-key-stdin</code>.</p><pre>panda media list --json
panda media credentials save --id CREDENTIAL_UUID --revision 0 --target xai --name Studio --api-key-stdin --json &lt; private-provider-key
panda media connect --id CONNECTION_UUID --revision 0 --preset grok-image --model grok-imagine-image-2.0 --credential-id CREDENTIAL_UUID --json
panda media cli list --json
panda media cli register --id PACKAGE --revision REVISION --fingerprint FINGERPRINT --json</pre></section>
<section id="reference"><h2>Command reference</h2>${commandReference()}</section></main></body></html>\n`;
}
