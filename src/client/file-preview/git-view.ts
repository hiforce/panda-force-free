import { requireElement } from "../core/dom.js";
import { requestJson } from "../core/http-json.js";
import { getBrowserI18n, setMessageHtml, setOpaqueText } from "../i18n/index.js";
import type { TextPreviewTarget } from "../contracts/file-preview.js";

import { withPreviewDeadline } from "./source.js";

export type GitMode = "diff" | "history";
type GitTarget = Pick<TextPreviewTarget, "cwd" | "path" | "gitStatus"> & { commit?: string };

interface GitHistoryEntry {
  hash: string;
  shortHash: string;
  subject: string;
  author: string;
  date: string;
}

export function readPreviewGit(mode: GitMode, target: GitTarget, cancellation: AbortSignal) {
  const params = new URLSearchParams({ cwd: target.cwd, path: target.gitStatus?.repoPath || target.path });
  return withPreviewDeadline(cancellation, async (signal) => {
    const options = { signal, cache: "no-store" } as const;
    if (mode === "history") {
      params.set("limit", "50");
      const result = await requestJson<{ items?: GitHistoryEntry[] }>(`/api/git/history?${params}`, options);
      return { mode, items: result.items ?? [] } as const;
    }
    params.set("scope", target.commit ? "commit" : "head");
    if (target.commit) params.set("commit", target.commit);
    const result = await requestJson<{ diff?: string }>(`/api/git/diff?${params}`, options);
    return { mode, diff: result.diff } as const;
  });
}

function diffClass(line: string) {
  if (line.startsWith("+") && !line.startsWith("+++")) return "diff-add";
  if (line.startsWith("-") && !line.startsWith("---")) return "diff-delete";
  return line.startsWith("@@") || line.startsWith("diff ") ? "diff-header" : "diff-context";
}

export function previewDiff(diff: string | undefined) {
  const pre = document.createElement("pre");
  pre.className = "file-preview-diff";
  for (const line of String(diff || "")
    .replace(/\r\n?/g, "\n")
    .split("\n")) {
    const row = document.createElement("div");
    row.className = diffClass(line);
    setOpaqueText(row, line || " ");
    pre.append(row);
  }
  return pre;
}

export function previewHistory(items: GitHistoryEntry[], showCommit: (commit: string) => void) {
  const list = document.createElement("div");
  list.className = "file-history-list";
  for (const item of items) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "file-history-item";
    const date = new Date(item.date);
    setMessageHtml(button, "<strong></strong><small></small><time></time>");
    setOpaqueText(requireElement("strong", button), `${item.shortHash} ${item.subject}`);
    setOpaqueText(requireElement("small", button), item.author);
    setOpaqueText(
      requireElement("time", button),
      Number.isNaN(date.valueOf()) ? item.date : getBrowserI18n().format.dateTime(date),
    );
    button.onclick = () => showCommit(item.hash);
    list.append(button);
  }
  return list;
}
