import { lstatSync, realpathSync } from "node:fs";
import { basename, extname, isAbsolute, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { HarnessMessage, HarnessRun } from "../../shared/harness/contracts.js";
import { inside } from "../security/path-utils.js";
import { resolveLocalFile } from "../workspace/files.js";
import { resolveLocalImage } from "../workspace/images.js";

const raster = /\.(?:avif|bmp|gif|jpe?g|png|webp)$/i;
// Only recognized deliverable formats are inferred from prose; arbitrary code and secrets are not.
const suffixes =
  "avif|bmp|gif|jpe?g|png|webp|svg|pdf|pptx?|odp|docx?|odt|xlsx?|ods|csv|tsv|txt|md|rtf|html|zip|7z|tar|gz|mp3|wav|ogg|opus|m4a|flac|aac|aiff|mp4|webm|mov|m4v|mkv|avi";
const deliverable = new RegExp("\\.(?:" + suffixes + ")$", "i");
const mentioned = new RegExp("\\.(?:" + suffixes + ")\\b", "i");
const maxText = 128 * 1024;
const maxReferences = 12;
const maxMessages = 48;
const clockTolerance = 30_000;

interface ReferencedFile {
  path: string;
  name: string;
  preview: boolean;
  linked: boolean;
  displayed: boolean;
}

function pathReference(raw: string, cwd: string, conversationId: string) {
  const value = raw.trim().replace(/^<([^<>]+)>$/, "$1");
  if (value.length > 1024 || /[\\\p{Cc}\p{Cf}\p{Cs}]/u.test(value)) return;
  let path: string;
  try {
    if (/^file:\/\//i.test(value)) path = fileURLToPath(value);
    else if (/^sandbox:\//i.test(value)) path = decodeURIComponent(value.slice(8));
    else {
      if (/^(?:[a-z][a-z0-9+.-]*:|~|#)/i.test(value)) return;
      path = decodeURIComponent(value);
    }
  } catch {
    return;
  }
  if (!deliverable.test(path) || /[\\\p{Cc}\p{Cf}\p{Cs}]/u.test(path) || path.split("/").includes("..")) return;
  const resolved = resolve(cwd, path);
  const suffix = relative(cwd, resolved);
  if (!suffix || !inside(resolved, cwd) || isAbsolute(suffix) || suffix.split(sep).some((part) => part.startsWith(".")))
    return;
  const parts = suffix.split(sep);
  // Never publish an uploaded source, another conversation's attachment or a working intermediate.
  const ownOutput =
    parts[0] === "attachments" && parts[1] === "output" && parts[2] === conversationId && parts.length > 3;
  if (parts[0] === "attachments" && !ownOutput) return;
  return {
    resolved,
    ownOutput,
    renderable: /^(?:\/|\.\/|file:\/\/|sandbox:\/)/i.test(value),
  };
}

function markdownLabel(value: string) {
  return value.replace(/[\\[\]`*!<>]/g, "\\$&");
}

function href(path: string) {
  return encodeURI(path).replace(/[?#()<>]/g, (value) => encodeURIComponent(value));
}

/** Only turn-owned, explicit deliverable references in the authorized conversation workspace are enriched.
 * This is a presentation projection: existing transcripts and repository files are never rewritten.
 */
export function generatedFileReferences(
  text: string,
  cwd: string,
  conversationId: string,
  startedAt: number,
  completedAt: number,
) {
  if (
    !text ||
    !Number.isFinite(startedAt) ||
    startedAt <= 0 ||
    !Number.isFinite(completedAt) ||
    completedAt < startedAt
  )
    return text;
  const tail = text.slice(-maxText);
  const references = new Map<string, ReferencedFile>();
  // Markdown/backticks preserve names with spaces. A separate unquoted token handles
  // common plain filenames such as "presentation.pptx" or "recording.mp3".
  const tokenCharacter = /[^\s`<>[\](){}，。！？；：“”‘’"'，,;!?]/.source;
  const tokens = new RegExp(
    /(!?)\[[^\]\r\n]{0,240}\]\((<[^>\r\n]{1,1024}>|[^)\r\n]{1,1024})\)|`([^`\r\n]{1,1024})`/.source +
      "|(?<!" +
      tokenCharacter +
      ")(" +
      tokenCharacter +
      "{1,1024}\\.(?:" +
      suffixes +
      "))(?![\\w]|\\.[\\w])",
    "giu",
  );
  for (const token of tail.matchAll(tokens)) {
    const raw = token[2] ?? token[3] ?? token[4]!;
    const path = pathReference(raw, cwd, conversationId);
    if (!path) continue;
    const linked = token[2] !== undefined && path.renderable && token[1] !== "!";
    const displayed = token[2] !== undefined && path.renderable && token[1] === "!";
    const previous = references.get(path.resolved);
    if (previous) {
      previous.linked ||= linked;
      previous.displayed ||= displayed;
      continue;
    }
    if (references.size >= maxReferences) continue;
    try {
      const stat = lstatSync(path.resolved);
      if (
        !stat.isFile() ||
        stat.isSymbolicLink() ||
        stat.nlink !== 1 ||
        realpathSync(path.resolved) !== path.resolved ||
        (!path.ownOutput && (stat.mtimeMs < startedAt - clockTolerance || stat.mtimeMs > completedAt + clockTolerance))
      )
        continue;
      const source = pathToFileURL(path.resolved).href;
      const file = resolveLocalFile(source, { cwd, allowedRoots: [cwd] });
      if (file.path !== path.resolved) continue;
      let preview = false;
      if (raster.test(extname(file.path))) {
        try {
          preview = resolveLocalImage(source, { cwd, allowedRoots: [cwd] }).path === file.path;
        } catch {}
      }
      references.set(file.path, { path: file.path, name: basename(file.path), preview, linked, displayed });
    } catch {
      /* Missing files and unsupported downloads are not advertised. */
    }
  }
  const blocks: string[] = [];
  for (const file of references.values()) {
    const label = markdownLabel(file.name);
    const target = href(file.path);
    if (file.preview && !file.displayed) blocks.push(`![${label}](<${target}>)`);
    if (!file.linked) blocks.push(`[${label}](<${target}>)`);
  }
  return blocks.length ? text + "\n\n" + blocks.join("\n\n") : text;
}

export function withHarnessOutputReferences(
  messages: HarnessMessage[],
  cwd: string,
  conversationId: string,
  lastRun?: Pick<HarnessRun, "id" | "status" | "createdAt" | "updatedAt"> | null,
) {
  let root: string;
  try {
    root = realpathSync(cwd);
    if (root !== resolve(cwd) || !lstatSync(root).isDirectory()) return messages;
  } catch {
    return messages;
  }
  let nextUserAt = Date.now();
  let remaining = maxMessages;
  for (let index = messages.length - 1; index >= 0 && remaining > 0; index--) {
    const message = messages[index]!;
    if (message.role === "user" && message.createdAt > 0) nextUserAt = message.createdAt;
    if (message.role !== "assistant" || message.status !== "complete" || !mentioned.test(message.text.slice(-maxText)))
      continue;
    const latest = message.runId === lastRun?.id;
    if (latest && lastRun.status !== "complete") continue;
    remaining--;
    const text = generatedFileReferences(
      message.text,
      root,
      conversationId,
      latest ? lastRun.createdAt : message.createdAt,
      latest ? lastRun.updatedAt : nextUserAt,
    );
    if (text !== message.text) messages[index] = { ...message, text };
  }
  return messages;
}
