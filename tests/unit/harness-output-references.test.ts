import { expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, linkSync, writeFileSync, rmSync, symlinkSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { generatedFileReferences, withHarnessOutputReferences } from "../../src/server/harness/output-references.js";
import { projectHarnessHistory } from "../../src/server/harness/conversation-read.js";
import { harnessPresentation } from "../../src/shared/harness/presentation.js";
import type { HarnessHistoryEvent, HarnessMessage, HarnessRun } from "../../src/shared/harness/contracts.js";
import { JSDOM } from "jsdom";
import { renderAssistantMarkdown } from "../../src/client/conversation-presentation/markdown.js";

const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jR8cAAAAASUVORK5CYII=",
  "base64",
);
function fixture() {
  const root = mkdtempSync(join(tmpdir(), "pf-output-references-"));
  const start = Date.now() - 2_000,
    end = Date.now() + 2_000;
  return { root, start, end, clean: () => rmSync(root, { recursive: true, force: true }) };
}

test("Qwen's plain image filenames become verified previews and download links", () => {
  const { root, start, end, clean } = fixture();
  try {
    writeFileSync(join(root, "greek-history.png"), png);
    writeFileSync(join(root, "greek-history.svg"), '<svg xmlns="http://www.w3.org/2000/svg"/>');
    const original = "图片已完成。文件位置：\n- `greek-history.png`\n- `greek-history.svg`";
    const body = generatedFileReferences(original, root, "session", start, end);
    expect(body).toContain(`![greek-history.png](<${root}/greek-history.png>)`);
    expect(body).toContain(`[greek-history.svg](<${root}/greek-history.svg>)`);
    expect(body).not.toContain("![greek-history.svg]");
    expect(body.startsWith(original)).toBe(true);
    expect(generatedFileReferences(body, root, "session", start, end)).toBe(body);
    const dom = new JSDOM("");
    const previous = globalThis.window;
    globalThis.window = dom.window as unknown as Window & typeof globalThis;
    try {
      const html = renderAssistantMarkdown(body, { cwd: root });
      expect(html).toContain("/api/images/local?");
      expect(html).toContain("greek-history.png");
      expect(html).toContain("greek-history.svg");
    } finally {
      dom.window.close();
      if (previous) globalThis.window = previous;
      else delete (globalThis as { window?: unknown }).window;
    }
  } finally {
    clean();
  }
});

test("only explicit current regular images are projected; no source, other-session, traversal or symlink links", () => {
  const { root, start, end, clean } = fixture();
  const outside = mkdtempSync(join(tmpdir(), "pf-output-external-"));
  try {
    for (const sub of [
      "attachments/input",
      "attachments/output/other",
      "attachments/output/session",
      "attachments/work/session",
      ".ssh",
    ])
      mkdirSync(join(root, sub), { recursive: true });
    for (const name of [
      "attachments/input/source.png",
      "attachments/output/other/other.png",
      "attachments/output/session/owned.png",
      "attachments/work/session/temp.png",
      ".ssh/hidden.png",
      "old.png",
    ])
      writeFileSync(join(root, name), png);
    utimesSync(join(root, "old.png"), new Date(start - 120000), new Date(start - 120000));
    writeFileSync(join(outside, "external.png"), png);
    symlinkSync(join(outside, "external.png"), join(root, "link.png"));
    const text =
      "`attachments/input/source.png` `attachments/output/other/other.png` `attachments/output/session/owned.png` `attachments/work/session/temp.png` `.ssh/hidden.png` `old.png` `link.png` `" +
      outside +
      "/external.png`";
    const original = generatedFileReferences(text, root, "session", start, end);
    const added = original.slice(text.length);
    expect(added).toContain("owned.png");
    for (const name of ["source.png", "other.png", "temp.png", "hidden.png", "old.png", "link.png", "external.png"])
      expect(added).not.toContain(name);
  } finally {
    clean();
    rmSync(outside, { recursive: true, force: true });
  }
});

const run: Pick<
  HarnessRun,
  "assistantMessageId" | "id" | "runtimeId" | "model" | "createdAt" | "updatedAt" | "status"
> = {
  assistantMessageId: "assistant",
  id: "run",
  runtimeId: "qwen",
  model: "test",
  createdAt: 1000,
  updatedAt: 2000,
  status: "complete",
};
test("clipped tool failures do not become failed conversation turns; terminal receipt is authoritative", () => {
  const events: HarnessHistoryEvent[] = [
    { type: "status", seq: 10, messageId: "tool", runId: "run", status: "error" },
    { type: "text", seq: 11, messageId: "assistant", runId: "run", text: "Image prepared." },
    { type: "status", seq: 12, messageId: "assistant", status: "complete" },
  ];
  const messages = projectHarnessHistory(events, true, run);
  expect(messages[0]).toMatchObject({ role: "tool", status: "error" });
  expect(messages[1]).toMatchObject({ role: "assistant", runId: "run", status: "complete" });
  const conversation = {
    id: "session",
    projectId: null,
    cwd: "/temp",
    title: "Drawing",
    runtimeId: "qwen",
    revision: 1,
    lastSeq: 12,
    activeRunId: null,
    createdAt: 1000,
    updatedAt: 2000,
    archivedAt: null,
  };
  const snapshot = {
    conversation,
    messages,
    run: { ...run, effort: null },
    runtime: null,
    cursor: "1",
    history: { beforeBytes: 0, hasEarlier: true },
  };
  expect(harnessPresentation(snapshot).turns[0]?.status).toBe("completed");
  const active = harnessPresentation({
    ...snapshot,
    conversation: { ...conversation, activeRunId: "run" },
    run: { ...run, status: "running", effort: null },
  });
  expect(active.turns[0]?.status).toBe("inProgress");
  const actualError = harnessPresentation({
    ...snapshot,
    run: { ...run, status: "error", error: "unavailable", effort: null },
  });
  expect(actualError.turns[0]).toMatchObject({ status: "failed", error: { code: "unavailable" } });
});

test("read-time output enrichment can recover an existing completed Qwen conversation without changing stored text", () => {
  const { root, start, end, clean } = fixture();
  try {
    writeFileSync(join(root, "greek-history.png"), png);
    const m: HarnessMessage = {
      id: "assistant",
      role: "assistant",
      seq: 2,
      runId: "run",
      runtimeId: "qwen",
      model: "test",
      text: "完成：`greek-history.png`",
      attachments: [],
      status: "complete",
      createdAt: start,
    };
    const original = m.text;
    const result = withHarnessOutputReferences([m], root, "session", {
      id: "run",
      createdAt: start,
      updatedAt: end,
      status: "complete",
    });
    expect(result[0]?.text).toContain("![greek-history.png]");
    expect(m.text).toBe(original);
    expect(
      withHarnessOutputReferences([m], root, "session", {
        id: "run",
        createdAt: start,
        updatedAt: end,
        status: "running",
      })[0]?.text,
    ).toBe(original);
  } finally {
    clean();
  }
});

test("all Harness runtimes can publish a verified slide deck, document, archive, audio and video by name", () => {
  const { root, start, end, clean } = fixture();
  try {
    const names = [
      "greek-history.pptx",
      "Project Summary.pdf",
      "report.docx",
      "report.xlsx",
      "brief.zip",
      "voice.wav",
      "movie.mp4",
    ];
    for (const name of names) writeFileSync(join(root, name), "fixture");
    writeFileSync(join(root, "secret.pem"), "not a deliverable");
    const text =
      "完成：greek-history.pptx；`Project Summary.pdf`，`report.docx`、[Sheet](report.xlsx)，brief.zip，voice.wav。 also movie.mp4. `secret.pem`";
    const projected = generatedFileReferences(text, root, "session", start, end);
    for (const name of names)
      expect(projected.slice(text.length)).toContain("[" + name + "](<" + root + "/" + encodeURI(name) + ">)");
    expect(projected.slice(text.length)).not.toContain("secret.pem");
    expect(projected.slice(text.length)).not.toContain("![");
    expect(generatedFileReferences(projected, root, "session", start, end)).toBe(projected);
    for (const runtimeId of ["qwen", "grok", "claude", "codex", "custom-acp"]) {
      const message: HarnessMessage = {
        id: "assistant",
        role: "assistant",
        seq: 2,
        runId: "run",
        runtimeId,
        model: "test",
        text,
        attachments: [],
        status: "complete",
        createdAt: start,
      };
      const result = withHarnessOutputReferences([message], root, "session", {
        id: "run",
        createdAt: start,
        updatedAt: end,
        status: "complete",
      });
      expect(result[0]?.text).toBe(projected);
      expect(message.text).toBe(text);
    }
  } finally {
    clean();
  }
});

test("generated binary links exclude out-of-scope material, stale files, hardlinks and deceptive paths", () => {
  const { root, start, end, clean } = fixture();
  try {
    for (const dir of [
      "attachments/input",
      "attachments/work/session",
      "attachments/output/other",
      "attachments/output/session",
      ".secrets",
    ])
      mkdirSync(join(root, dir), { recursive: true });
    const blocked = [
      "attachments/input/input.pptx",
      "attachments/work/session/work.mp4",
      "attachments/output/other/other.mp3",
      ".secrets/private.xlsx",
      "stale.pptx",
      "outside.mp4",
      "report.pptx.exe",
    ];
    for (const name of blocked) writeFileSync(join(root, name), "fixture");
    utimesSync(join(root, "stale.pptx"), new Date(start - 120000), new Date(start - 120000));
    writeFileSync(join(root, "attachments/output/session/result.pptx"), "fixture");
    symlinkSync(join(root, "outside.mp4"), join(root, "link.mp4"));
    linkSync(join(root, "outside.mp4"), join(root, "hard.mp4"));
    const text = [
      ...blocked,
      "link.mp4",
      "hard.mp4",
      "https://other.invalid/outside.mp4",
      "attachments/output/session/result.pptx",
    ].join(" ");
    const added = generatedFileReferences(text, root, "session", start, end).slice(text.length);
    expect(added).toContain("result.pptx");
    for (const name of [...blocked, "link.mp4", "hard.mp4"]) expect(added).not.toContain(name);
  } finally {
    clean();
  }
});

test("the common Harness projection preserves the owned original image and its filename for the shared user renderer", () => {
  const url = "/api/chat-materials/original?id=12345678-1234-4123-8123-123456789abc";
  const conversation = {
    id: "session",
    projectId: null,
    cwd: "/tmp",
    title: "Image",
    runtimeId: "qwen",
    revision: 1,
    lastSeq: 1,
    activeRunId: null,
    createdAt: 1000,
    updatedAt: 2000,
    archivedAt: null,
  };
  for (const runtimeId of ["qwen", "grok", "claude", "codex", "custom-acp"]) {
    const message: HarnessMessage = {
      id: "user",
      seq: 1,
      role: "user",
      runtimeId,
      runId: "run",
      model: null,
      text: "Describe this image",
      status: "complete",
      createdAt: 1000,
      attachments: [
        {
          id: "material:12345678-1234-4123-8123-123456789abc",
          name: "sample.png",
          kind: "image",
          mimeType: "image/png",
          bytes: 100,
          url,
        },
      ],
    };
    const visible = harnessPresentation({
      conversation: { ...conversation, runtimeId },
      messages: [message],
      run: null,
      runtime: null,
      cursor: "1",
      history: { beforeBytes: 0, hasEarlier: false },
    });
    expect(visible.turns[0]?.items[0]?.content?.[1]).toEqual({ type: "image", url, name: "sample.png" });
  }
});
