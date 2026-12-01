import { isSupportedLocale, resolveLocale } from "../shared/i18n/locale-policy.js";
import { localizedText } from "../shared/presentation/localized.js";
import { isRecord } from "../shared/records.js";

const copy = {
  en: {
    list: (item: string) => `Lists ${item}.`,
    search: (item: string) => `Finds matching ${item}.`,
    empty: "No entries were returned.",
    next: "Next page",
    state: "Status",
    unavailable: "Unavailable",
    available: "Available",
    unconfigured: "This feature is not configured.",
    truncated: "The result is truncated. Narrow the query to see more entries.",
    detail: (read: string, list: string) => `To view details, use ${read}. Get the full ID from ${list}.`,
  },
  "zh-CN": {
    list: (item: string) => `查看${item}。`,
    search: (item: string) => `查找匹配的${item}。`,
    empty: "没有返回条目。",
    next: "下一页",
    state: "状态",
    unavailable: "不可用",
    available: "可用",
    unconfigured: "此功能尚未配置。",
    truncated: "结果已截断。缩小查询范围可查看其他条目。",
    detail: (read: string, list: string) => `用 ${read} 查看详情，完整 ID 可从 ${list} 获取。`,
  },
  "zh-HK": {
    list: (item: string) => `查看${item}。`,
    search: (item: string) => `搜尋符合條件的${item}。`,
    empty: "沒有傳回項目。",
    next: "下一頁",
    state: "狀態",
    unavailable: "不可用",
    available: "可用",
    unconfigured: "此功能尚未設定。",
    truncated: "結果已截斷。縮窄搜尋範圍可查看其他項目。",
    detail: (read: string, list: string) => `用 ${read} 查看詳情，完整 ID 可在 ${list} 找到。`,
  },
  "zh-TW": {
    list: (item: string) => `查看${item}。`,
    search: (item: string) => `查找符合條件的${item}。`,
    empty: "沒有傳回項目。",
    next: "下一頁",
    state: "狀態",
    unavailable: "無法使用",
    available: "可使用",
    unconfigured: "這項功能尚未設定。",
    truncated: "結果已截斷。縮小查詢範圍可查看其他項目。",
    detail: (read: string, list: string) => `使用 ${read} 查看詳細資訊，完整 ID 可透過 ${list} 取得。`,
  },
};

const labels: Record<string, readonly [string, string, string, string]> = {
  results: ["results", "结果", "結果", "結果"],
  skills: ["available skills and what they do", "可用技能及用途", "可用技能及其用途", "可用技能與用途"],
  templates: ["available templates and what they are used for", "可用模板及用途", "可用範本及其用途", "可用範本與用途"],
  projects: ["accessible projects", "可访问的项目", "可存取的項目", "可存取的專案"],
  members: ["project members", "项目成员", "項目成員", "專案成員"],
  documents: ["documents", "文档", "文件", "文件"],
  spaces: ["document spaces", "文档空间", "文件空間", "文件空間"],
  sources: ["saved sources", "已保存的来源", "已儲存的來源", "已儲存的來源"],
  connections: ["connections", "连接", "連線", "連線"],
  rules: ["knowledge rules", "知识规则", "知識規則", "知識規則"],
  entries: ["entries", "条目", "項目", "項目"],
  hits: ["saved content", "已保存的内容", "已儲存的內容", "已儲存的內容"],
  sessions: ["conversations", "会话", "對話", "對話"],
  tasks: ["tasks", "任务", "工作", "任務"],
  jobs: ["jobs", "后台任务", "背景工作", "背景任務"],
  builds: ["builds", "构建", "建置", "建置"],
  files: ["files", "文件", "檔案", "檔案"],
  assets: ["assets", "素材", "素材", "素材"],
  artifacts: ["generated artifacts", "生成的产物", "已產生的成品", "已產生的產物"],
  assistants: ["assistants", "助理", "助理", "助理"],
  keys: ["keys", "密钥", "金鑰", "金鑰"],
  users: ["users", "用户", "用戶", "使用者"],
  clients: ["registered clients", "已注册的客户端", "已註冊的用戶端", "已註冊的用戶端"],
  profiles: ["saved connections", "已保存的连接", "已儲存的連線", "已儲存的連線"],
  runtimes: ["available runtimes", "可用运行实例", "可用執行個體", "可用執行環境"],
  targets: ["publishing destinations", "发布目标", "發佈目的地", "發佈目的地"],
  commands: ["command availability", "命令可用性", "指令可用性", "指令可用性"],
  capabilities: ["capabilities", "权限能力", "權限能力", "權限能力"],
  credentials: ["credentials", "凭据", "憑證", "憑證"],
  packages: ["CLI packages", "CLI 软件包", "CLI 套件", "CLI 套件"],
  presets: ["presets", "预设", "預設", "預設"],
  messages: ["messages", "消息", "訊息", "訊息"],
  executors: ["executors", "执行器", "執行器", "執行器"],
  website: ["websites", "站点", "網站", "網站"],
  social: ["social accounts", "社交账号", "社交帳戶", "社群帳號"],
  items: ["entries", "条目", "項目", "項目"],
};

const localeIndex = { en: 0, "zh-CN": 1, "zh-HK": 2, "zh-TW": 3 } as const;

function text(value: unknown): string {
  return typeof value === "string" ? value.replace(/[\p{Cc}\p{Cf}]/gu, " ").trim() : "";
}

function prose(value: string) {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replace(/[\\`*_[\]~]/gu, "\\$&");
}

function code(value: string) {
  const ticks = value.match(/`+/gu);
  if (!ticks) return "`" + value + "`";
  const fence = "`".repeat(Math.max(...ticks.map((part) => part.length)) + 1);
  return fence + " " + value + " " + fence;
}

function labelField(label: Record<string, unknown>, field: "name" | "description", locale: string) {
  const translations: Record<string, string> = {};
  if (isRecord(label.labels)) {
    for (const [language, entry] of Object.entries(label.labels)) {
      if (isRecord(entry) && text(entry[field])) translations[language] = text(entry[field]);
    }
  }
  return localizedText(translations, locale) || text(label[field]);
}

const displayFields: Record<string, readonly string[]> = {
  documents: ["version"],
  spaces: ["version"],
  tasks: ["state", "status"],
  jobs: ["kind", "state"],
  sessions: ["runtimeId", "updatedAt", "status"],
  profiles: ["server", "kind"],
  projects: ["code", "role"],
  runtimes: ["kind", "status"],
  assistants: ["code", "active"],
  assets: ["kind", "version"],
  hits: ["score"],
  skills: [],
  templates: [],
  commands: ["scope", "effect", "available", "reason"],
};
const commonFields = ["state", "status", "phase", "role", "version", "runtimeId", "engine", "kind", "type"];

function displayValue(entry: Record<string, unknown>, key: string, locale: keyof typeof copy) {
  const value = entry[key];
  if (typeof value === "boolean") return copy[locale][value ? "available" : "unavailable"];
  if (key === "status" && isRecord(value)) return text(value.type);
  if (key === "updatedAt" && typeof value === "number") {
    const date = new Date(value);
    return Number.isNaN(date.valueOf()) ? "" : date.toISOString();
  }
  return typeof value === "number" && Number.isFinite(value) ? String(value) : text(value);
}

function rowLine(entry: unknown, locale: keyof typeof copy, field: string) {
  if (typeof entry === "string") return text(entry) ? "- " + prose(text(entry)) : "";
  if (!isRecord(entry)) return "";
  const label = isRecord(entry.label) ? entry.label : { name: entry.label };
  const id = (isRecord(entry.reference) ? text(entry.reference.exportId) : "") || text(entry.id || entry.path);
  const name =
    labelField(label, "name", locale) ||
    text(entry.title || entry.name || entry.displayName || entry.code || entry.path || entry.fileName);
  const description =
    labelField(label, "description", locale) ||
    text(entry.description || entry.summary || entry.snippet || entry.excerpt || entry.text);
  const metadata = [
    ...new Set((displayFields[field] ?? commonFields).map((key) => displayValue(entry, key, locale))),
  ].filter((value) => value && value !== id && value !== name);
  if (!name && !id && !description && !metadata.length) return "";
  const identifier = id && id !== name ? code(id) : "";
  const details = [identifier, ...metadata.map(prose)].filter(Boolean);
  return (
    "- " +
    (name ? "**" + prose(name) + "**" : details.shift() || prose(description)) +
    (details.length ? " (" + details.join(" · ") + ")" : "") +
    (description && (name || id) ? " — " + prose(description) : "")
  );
}

export function isCliListOrQuery(command: string) {
  return (
    /(?:^| )(?:list|query|search)$/u.test(command) ||
    ["auth profiles", "system capabilities", "sessions messages", "jobs artifacts"].includes(command)
  );
}

export function cliQueryMarkdown(
  command: string,
  data: Record<string, unknown>,
  language = process.env.PANDA_CLI_LOCALE || process.env.LC_ALL || process.env.LC_MESSAGES || process.env.LANG || "",
) {
  const resolved = resolveLocale("system", [language.split(/[.@]/u, 1)[0]!]);
  const locale = isSupportedLocale(resolved) ? resolved : "en";
  const message = copy[locale];
  const resource = (field: string) => (labels[field] ?? labels.results!)[localeIndex[locale]];
  const groups = Object.entries(data).filter((entry): entry is [string, unknown[]] => Array.isArray(entry[1]));
  if (!groups.length) return null;
  const name = "panda " + command;
  const action = / (?:query|search)$/u.test(command) ? message.search : message.list;
  const lines = [code(name) + " " + action(resource(groups.length === 1 ? groups[0]![0] : "results"))];
  const state = text(data.state || data.status);
  if (state) lines.push(message.state + " · " + code(state));
  if (data.configured === false) lines.push(message.unconfigured);
  for (const [field, entries] of groups) {
    if (groups.length > 1) lines.push("**" + resource(field) + "**");
    const rows = entries.map((entry) => rowLine(entry, locale, field)).filter(Boolean);
    lines.push(rows.length ? rows.join("\n") : message.empty);
  }
  if ((command === "skills list" || command === "templates list") && groups.some(([, items]) => items.length)) {
    const domain = command.split(" ")[0]!;
    lines.push(message.detail(code("panda " + domain + " read --id ID"), code(name + " --json")));
  }
  const cursor = text(data.nextCursor);
  const offset = data.nextOffset ?? data.next;
  if (cursor) lines.push(message.next + " · " + code("--cursor") + " " + code(cursor));
  else if (typeof offset === "number") lines.push(message.next + " · " + code("--offset " + offset));
  if (data.truncated === true) lines.push(message.truncated);
  return lines.join("\n\n") + "\n";
}
