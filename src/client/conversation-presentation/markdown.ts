import katex from "katex";
import { marked } from "marked";
import { attachmentDisplayUrl, attachmentUrlName, ownedMaterialUrl } from "../../shared/attachment-urls.js";
import { escapeHtml } from "../../shared/html.js";
import { isRecord } from "../../shared/records.js";
import { sanitizeRichText } from "../core/html-safety.js";

type ProtectedMarkup = { marker: string; blocks: string[] };
type FileReference = NonNullable<ReturnType<typeof parseFileReference>>;

const stash = (store: ProtectedMarkup, html: string) => {
  const token = `${store.marker}${store.blocks.length}END`;
  store.blocks.push(html);
  return token;
};

const decodeAttribute = (value: unknown = "") =>
  String(value)
    .replaceAll("&amp;", "&")
    .replaceAll("&quot;", '"')
    .replaceAll("&#39;", "'")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">");

export function agentMessageText(item: unknown = {}, fallback = "") {
  if (!isRecord(item)) return stripAgentInternalMarkup(fallback);
  let text: string;
  if (typeof item.text === "string") text = item.text;
  else if (typeof item.content === "string") text = item.content;
  else if (!Array.isArray(item.content)) text = fallback;
  else
    text =
      item.content
        .map((part: unknown) => {
          if (typeof part === "string") return part;
          if (!isRecord(part)) return "";
          return typeof part.text === "string"
            ? part.text
            : typeof part.content === "string"
              ? part.content
              : typeof part.value === "string"
                ? part.value
                : "";
        })
        .join("") || fallback;
  return stripAgentInternalMarkup(text);
}

export function stripAgentInternalMarkup(value: unknown = "") {
  const source = String(value || "");
  const cleaned = source.replace(/\n*<oai-mem-citation>\s*[\s\S]*?<\/oai-mem-citation>\s*/gi, "");
  return cleaned === source ? source : cleaned.trimEnd();
}

export function parseFileReference(href: unknown = "") {
  const value = decodeAttribute(href);
  if (!value || /^(?:https?:|mailto:|#)/i.test(value)) return null;
  const path = value.replace(/^file:\/\//i, "").replace(/^sandbox:/i, "");
  const match = path.match(/^((?:\/|~\/|\.{1,2}\/|[A-Za-z]:[\\/])[^?#]*?)(?::(\d+)(?:-(\d+))?)?$/);
  if (!match) return null;
  return {
    path: match[1],
    lineStart: match[2] ? Number(match[2]) : null,
    lineEnd: match[3] ? Number(match[3]) : null,
  };
}

function citationSuffix(reference: FileReference) {
  if (reference.lineStart == null) return "";
  return `:${reference.lineStart}${reference.lineEnd == null ? "" : `-${reference.lineEnd}`}`;
}

const IMAGE_EXTENSION = /\.(?:avif|bmp|gif|jpe?g|png|webp)(?:$|[?#])/i;
const SAFE_DATA_IMAGE = /^data:image\/(?:avif|bmp|gif|jpeg|png|webp);base64,[a-z0-9+/=\s]+$/i;

export function isImageReference(value: unknown = "") {
  const source = decodeAttribute(value).trim();
  if (SAFE_DATA_IMAGE.test(source) || /^blob:/i.test(source)) return true;
  const reference = parseFileReference(source);
  return IMAGE_EXTENSION.test(reference?.path || source);
}

export function localImageUrl(path: unknown, cwd = "", { thumbnail = false } = {}) {
  const query = new URLSearchParams({ path: String(path || "") });
  if (cwd) query.set("cwd", String(cwd));
  if (thumbnail) query.set("thumbnail", "1");
  return `/api/images/local?${query}`;
}

export function localDownloadUrl(path: unknown, cwd = "") {
  const query = new URLSearchParams({ path: String(path || "") });
  if (cwd) query.set("cwd", String(cwd));
  return `/api/files/download?${query}`;
}

function imageSource(source: unknown, cwd = "", explicit = false) {
  const value = decodeAttribute(source).trim();
  if (/^https?:\/\//i.test(value)) return attachmentDisplayUrl(value);
  if (ownedMaterialUrl(value)) return value;
  if (/^\/api\/images\/engine\?token=/.test(value)) return value;
  if (/^blob:/i.test(value) || SAFE_DATA_IMAGE.test(value)) return value;
  const reference = parseFileReference(value);
  if (!reference || (!explicit && !isImageReference(reference.path))) return null;
  return localImageUrl(reference.path, cwd);
}

function imageTitle(value: unknown = "") {
  const source = String(value ?? "");
  if (/^\/api\/images\/engine\?token=/.test(source))
    return new URL(source, "http://local").searchParams.get("name") || "Image";
  if (/^https?:\/\//i.test(source)) return attachmentUrlName(source);
  if (ownedMaterialUrl(source)) return "Image";
  const reference = parseFileReference(source);
  const path = reference?.path || source;
  const name = String(path).split(/[\\/]/).filter(Boolean).at(-1) || "Image";
  try {
    return decodeURIComponent(name);
  } catch {
    return name;
  }
}

export function renderImagePreview(source: unknown, { cwd = "", title = "", className = "", thumbnail = false } = {}) {
  const src = imageSource(source, cwd, true);
  if (!src) return "";
  const reference = parseFileReference(source);
  const label = title || imageTitle(source);
  const displaySrc =
    thumbnail && /^\/api\/images\/engine\?token=/.test(src)
      ? src + "&thumbnail=1"
      : thumbnail && reference
        ? localImageUrl(reference.path, cwd, { thumbnail: true })
        : src;
  return `<button type="button" class="message-image-button${className ? ` ${escapeHtml(className)}` : ""}" data-image-src="${escapeHtml(src)}" data-image-title="${escapeHtml(label)}"${reference ? ` data-image-path="${escapeHtml(reference.path)}"` : ""} aria-label="${escapeHtml(label)}"><img class="message-image" src="${escapeHtml(displaySrc)}" alt="${escapeHtml(label)}" loading="lazy" decoding="async"></button>`;
}

/** Older agent replies may deliver a shared output image as an inline-code path instead of Markdown. */
function renderAttachmentImagePaths(html: string, cwd: string) {
  if (!/attachments(?:\/|%2f)/i.test(html)) return html;
  const document = globalThis.window.document;
  const content = document.createRange().createContextualFragment(html);
  const seen = new Set();
  for (const code of content.querySelectorAll("code")) {
    if (code.closest("pre, a, button")) continue;
    const reference = parseFileReference(code.textContent);
    if (!reference || reference.lineStart != null || !isImageReference(reference.path)) continue;
    let path;
    try {
      path = decodeURIComponent(reference.path).replaceAll("\\", "/");
    } catch {
      continue;
    }
    if (
      !/^(?:\/|[A-Za-z]:\/)(?:.*\/)?attachments\/(?:output|work)\/[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}\/.+/i.test(
        path,
      ) ||
      path.split("/").some((part) => part === "." || part === "..") ||
      /[\r\n\0]/.test(path)
    )
      continue;
    // The existing authenticated image route remains the authority for roots, symlinks and actual bytes.
    const markup = seen.has(path)
      ? renderFileReference(reference, escapeHtml(imageTitle(path)), cwd)
      : renderImagePreview(reference.path, { cwd, title: imageTitle(path), thumbnail: true });
    seen.add(path);
    code.replaceWith(document.createRange().createContextualFragment(markup));
  }
  const container = document.createElement("div");
  container.append(content);
  return container.innerHTML;
}

function attributeValue(attributes: string, name: string) {
  const match = String(attributes).match(new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, "i"));
  return decodeAttribute(match?.[1] ?? match?.[2] ?? match?.[3] ?? "");
}

function renderImages(html: string, cwd: string) {
  return html.replace(/<img\b([^>]*)>/gi, (_, attributes) => {
    const source = attributeValue(` ${attributes}`, "src");
    const alt = attributeValue(` ${attributes}`, "alt");
    return (
      renderImagePreview(source, { cwd, title: alt || imageTitle(source) }) ||
      `<span class="message-image-unavailable">${escapeHtml(alt || "Image unavailable")}</span>`
    );
  });
}

function renderLinks(html: string, cwd: string) {
  return html.replace(/<a\s+[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi, (match, rawHref, label) => {
    const href = decodeAttribute(rawHref);
    const reference = parseFileReference(href);
    if (reference) return renderFileReference(reference, label, cwd);
    if (/^https?:\/\//i.test(href)) {
      const image = isImageReference(href);
      const target = attachmentDisplayUrl(href);
      return `<a href="${escapeHtml(target)}" target="_blank" rel="noopener noreferrer"${image ? ` class="image-citation" data-image-src="${escapeHtml(target)}" data-image-title="${escapeHtml(imageTitle(href))}"` : ""}>${label}</a>`;
    }
    return match;
  });
}

function renderFileReference(reference: FileReference, label: string, cwd: string) {
  const suffix = citationSuffix(reference);
  const image = isImageReference(reference.path);
  if (image) {
    const title = `View ${reference.path}${suffix}`;
    return `<a class="file-citation image-citation" href="#file-reference" data-file-reference="${escapeHtml(reference.path)}" data-image-src="${escapeHtml(localImageUrl(reference.path, cwd))}" data-image-title="${escapeHtml(imageTitle(reference.path))}" data-image-path="${escapeHtml(reference.path)}"${reference.lineStart == null ? "" : ` data-file-line-start="${reference.lineStart}"`}${reference.lineEnd == null ? "" : ` data-file-line-end="${reference.lineEnd}"`} title="${escapeHtml(title)}">${label}</a>`;
  }
  const title = `Open ${reference.path}${suffix}`;
  return `<a class="file-citation" href="#file-reference" data-file-reference="${escapeHtml(reference.path)}"${reference.lineStart == null ? "" : ` data-file-line-start="${reference.lineStart}"`}${reference.lineEnd == null ? "" : ` data-file-line-end="${reference.lineEnd}"`} data-file-cwd="${escapeHtml(cwd)}" title="${escapeHtml(title)}">${label}</a>`;
}

function protectCodexFileCitations(source: string, cwd: string, protectedBlocks: ProtectedMarkup) {
  return source.replace(/:codex-file-citation\{([^}\r\n]*)\}/gi, (directive, attributes) => {
    const path = attributeValue(` ${attributes}`, "path");
    const reference = parseFileReference(path);
    if (!reference) return directive;
    return stash(protectedBlocks, renderFileReference(reference, escapeHtml(imageTitle(reference.path)), cwd));
  });
}

function candidateSource(value: unknown) {
  const seen = new Set<object>();
  while (isRecord(value) && !seen.has(value)) {
    seen.add(value);
    value = value.url || value.path || value.src || value.imageUrl || value.image_url;
  }
  return typeof value === "string" ? value : "";
}

export function itemImageReferences(item: unknown = {}) {
  const references: { source: string; title: string }[] = [];
  if (!isRecord(item)) return references;
  const seen = new Set<string>();
  const add = (value: unknown, title?: unknown) => {
    const source = candidateSource(value).trim();
    if (!source || seen.has(source)) return;
    seen.add(source);
    references.push({ source, title: typeof title === "string" && title ? title : imageTitle(source) });
  };
  if (Array.isArray(item.imagePaths)) for (const path of item.imagePaths) add(path);
  if (/image/i.test(String(item.type || ""))) {
    for (const value of [item.path, item.savedPath, item.imagePath, item.src, item.url, item.imageUrl, item.image_url])
      add(value, item.alt || item.title || item.name);
  }
  for (const part of Array.isArray(item.content) ? item.content : []) {
    if (!isRecord(part) || !/image/i.test(String(part.type || ""))) continue;
    for (const value of [part.path, part.imagePath, part.src, part.url, part.imageUrl, part.image_url])
      add(value, part.alt || part.altText || part.title || part.name);
  }
  return references;
}

export function renderItemImages(
  item: unknown = {},
  { cwd = "", className = "message-image-grid", excludeText = "", thumbnail = false } = {},
) {
  const images = itemImageReferences(item).filter((image) => !excludeText.includes(image.source));
  const rendered = images
    .map((image) => renderImagePreview(image.source, { cwd, title: image.title, thumbnail }))
    .join("");
  return rendered ? `<div class="${escapeHtml(className)}">${rendered}</div>` : "";
}

function renderMath(source: string, protectedBlocks: ProtectedMarkup) {
  let text = source.replace(/```([\w+-]*)\n([\s\S]*?)```/g, (_, lang, code) =>
    stash(
      protectedBlocks,
      `<pre><code class="language-${escapeHtml(lang || "text")}">${escapeHtml(code.replace(/\n$/, ""))}</code></pre>`,
    ),
  );
  text = text.replace(/`([^`\n]+)`/g, (_, code) => stash(protectedBlocks, `<code>${escapeHtml(code)}</code>`));
  text = text.replace(/\$\$([\s\S]+?)\$\$/g, (_, formula) =>
    stash(
      protectedBlocks,
      katex.renderToString(formula.trim(), { displayMode: true, throwOnError: false, strict: "ignore" }),
    ),
  );
  text = text.replace(/(^|[^\\\w])\$([^$\n]+?)\$(?!\d)/g, (whole, prefix, formula) => {
    if (/^\d+(?:\.\d+)?(?:\s|$)/.test(formula.trim())) return whole;
    return (
      prefix +
      stash(
        protectedBlocks,
        katex.renderToString(formula.trim(), { displayMode: false, throwOnError: false, strict: "ignore" }),
      )
    );
  });
  return { text, protectedBlocks };
}

export function renderAssistantMarkdown(source: unknown = "", { cwd = "" } = {}) {
  const protectedBlocks: ProtectedMarkup = {
    marker:
      "PANDAPROTECTED" +
      Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, "0")).join(""),
    blocks: [],
  };
  const { text: protectedText } = renderMath(stripAgentInternalMarkup(source), protectedBlocks);
  const text = protectCodexFileCitations(protectedText, cwd, protectedBlocks);
  marked.setOptions({ gfm: true, breaks: true });
  let html = marked.parse(text, { async: false });
  // Remove untrusted CSS before restoring only locally generated code, citations and KaTeX.
  html = renderLinks(renderImages(sanitizeRichText(html), cwd), cwd);
  html = html.replace(
    new RegExp(protectedBlocks.marker + "(\\d+)END", "g"),
    (_, index) => protectedBlocks.blocks[Number(index)] || "",
  );
  return sanitizeRichText(renderAttachmentImagePaths(html, cwd), { allowStyles: true, allowImageButtons: true });
}

export { escapeHtml };
