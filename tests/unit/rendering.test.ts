import { afterAll, describe, expect, test } from "bun:test";
import {
  agentMessageText,
  isImageReference,
  itemImageReferences,
  localDownloadUrl,
  localImageUrl,
  parseFileReference,
  renderAssistantMarkdown,
  renderItemImages,
} from "../../src/client/conversation-presentation/markdown.js";

import { JSDOM } from "jsdom";
const previousWindow = globalThis.window;
const dom = new JSDOM("");
globalThis.window = dom.window;
afterAll(() => {
  dom.window.close();
  if (previousWindow === undefined) delete globalThis.window;
  else globalThis.window = previousWindow;
});

describe("assistant Markdown and LaTeX rendering", () => {
  test("previews legacy inline shared output images through the existing authenticated image route", () => {
    const path = "/home/panda/attachments/output/11111111-2222-4333-8444-555555555555/中国 历史漫画.png";
    const html = renderAssistantMarkdown("下载路径：`" + path + "`", { cwd: "/home/panda" });
    const fragment = dom.window.document.createRange().createContextualFragment(html);
    const preview = fragment.querySelector("button[data-image-src]")!;
    const src = new URL(preview.querySelector("img")!.getAttribute("src")!, "http://fixture");
    expect(src.pathname).toBe("/api/images/local");
    expect(src.searchParams.get("path")).toBe(path);
    expect(src.searchParams.get("cwd")).toBe("/home/panda");
    expect(src.searchParams.get("thumbnail")).toBe("1");
    expect(preview.getAttribute("data-image-path")).toBe(path);
    expect(preview.getAttribute("aria-label")).toBe("中国 历史漫画.png");
    expect(preview.getAttribute("data-image-src")).not.toContain("thumbnail");
  });

  test("keeps code examples and linked labels literal and avoids duplicate inline thumbnails", () => {
    const path = "/attachments/output/11111111-2222-4333-8444-555555555555/图.png";
    const html = renderAssistantMarkdown(
      "```text\n" + path + "\n```\n\n[`" + path + "`](https://example.com)\n\n`" + path + "`\n\n`" + path + "`",
    );
    const fragment = dom.window.document.createRange().createContextualFragment(html);
    expect(fragment.querySelector("pre code")!.textContent).toBe(path);
    expect(fragment.querySelector("a code")!.textContent).toBe(path);
    expect(fragment.querySelectorAll("button.message-image-button").length).toBe(1);
    expect(fragment.querySelectorAll("a.image-citation").length).toBe(1);
  });

  test("does not promote unrelated, incomplete, traversing or malformed paths into attachment previews", () => {
    const root = "/home/panda/attachments/output/11111111-2222-4333-8444-555555555555/";
    for (const path of [
      "/etc/private.png",
      root + "../private.png",
      root + "%2e%2e/private.png",
      root + "%00.png",
      root + "not-finished.pn",
      root + "report.pdf",
      root + "bad%xx.png",
    ]) {
      const html = renderAssistantMarkdown("`" + path + "`");
      expect(html).not.toContain("message-image-button");
    }
    const html = renderAssistantMarkdown("`" + root + '"<img src=x onerror=alert(1)>.png`');
    const fragment = dom.window.document.createRange().createContextualFragment(html);
    expect(fragment.querySelectorAll("img").length).toBe(1);
    expect(fragment.querySelector("[onerror]")).toBeNull();
    expect(fragment.querySelector("button")!.getAttribute("data-image-path")).toContain('"<img src=x');
  });

  test("fails closed when no DOM sanitizer environment is available", async () => {
    const renderer = new URL("../../src/client/conversation-presentation/markdown.js", import.meta.url).pathname;
    const child = Bun.spawn(
      [
        "bun",
        "--eval",
        `import { renderAssistantMarkdown } from ${JSON.stringify(renderer)}; renderAssistantMarkdown('<iframe srcdoc="malicious">');`,
      ],
      { stdout: "pipe", stderr: "pipe" },
    );
    const error = await new Response(child.stderr).text();
    expect(await child.exited).not.toBe(0);
    expect(error).toContain("HTML rendering requires a supported DOMPurify environment");
  });

  test("renders headings, lists and fenced code blocks", () => {
    const html = renderAssistantMarkdown("## Result\n\n- one\n- two\n\n```ts\nconst x = 1 < 2;\n```");
    expect(html).toContain("<h2>Result</h2>");
    expect(html).toContain("<li>one</li>");
    expect(html).toContain('class="language-ts"');
    expect(html).toContain("const x = 1 &lt; 2;");
  });

  test("renders inline and display LaTeX with KaTeX markup", () => {
    const html = renderAssistantMarkdown("Inline $E=mc^2$ and display:\n\n$$\\int_0^1 x^2 dx$$");
    expect(html).toContain('class="katex"');
    expect(html).toContain('class="katex-display"');
  });

  test("does not allow raw script or javascript links", () => {
    const html = renderAssistantMarkdown("<script>alert(1)</script> [bad](javascript:alert(1))");
    expect(html).not.toContain("<script");
    expect(
      dom.window.document.createRange().createContextualFragment(html).querySelector('a[href^="javascript:"]'),
    ).toBeNull();
    expect(dom.window.document.createRange().createContextualFragment(html).querySelector("script")).toBeNull();
  });

  test("keeps dollar amounts as text rather than math", () => {
    const html = renderAssistantMarkdown("The price is $5 and the total is $10.");
    expect(html).not.toContain('class="katex"');
    expect(html).toContain("$5");
  });

  test("normalizes structured agent output without changing streamed text", () => {
    expect(agentMessageText({ text: "Direct message" })).toBe("Direct message");
    expect(
      agentMessageText({
        content: [
          { type: "text", text: "Part one" },
          { type: "output_text", text: " and two" },
        ],
      }),
    ).toBe("Part one and two");
    expect(agentMessageText({ content: [{ type: "text", value: "Fallback" }] }, "Previous output")).toBe("Fallback");
  });

  test("hides internal memory metadata and renders Codex output citations as preview links", () => {
    const source = `Workbook ready.\n\n:codex-file-citation{path="/Users/home/Downloads/旅行 计划.xlsx" purpose="output" artifact_kind="workbook"}\n\n<oai-mem-citation>\n<citation_entries>\nMEMORY.md:158-189|note=[internal note]\n</citation_entries>\n<rollout_ids>\n019fc280-1ca5-7e50-934b-ad65b18d398c\n</rollout_ids>\n</oai-mem-citation>`;
    const text = agentMessageText({ text: source });
    const html = renderAssistantMarkdown(source, { cwd: "/Users/home" });
    expect(text).toBe(
      'Workbook ready.\n\n:codex-file-citation{path="/Users/home/Downloads/旅行 计划.xlsx" purpose="output" artifact_kind="workbook"}',
    );
    expect(html).toContain('class="file-citation"');
    expect(html).toContain('data-file-reference="/Users/home/Downloads/旅行 计划.xlsx"');
    expect(html).toContain('data-file-cwd="/Users/home"');
    expect(html).not.toContain("download=");
    expect(html).not.toContain("codex-file-citation");
    expect(html).not.toContain("MEMORY.md");
    expect(html).not.toContain("oai-mem-citation");
    expect(renderAssistantMarkdown('`:codex-file-citation{path="/tmp/literal.xlsx" purpose="output"}`')).toContain(
      "codex-file-citation",
    );
  });

  test("renders file citations separately from external links", () => {
    const html = renderAssistantMarkdown(
      "Changed [app.js](/Users/home/Projects/panda-force/public/app.js:186-199) and [docs](https://example.com/docs).",
    );
    expect(parseFileReference("/Users/home/Projects/panda-force/public/app.js:186-199")).toEqual({
      path: "/Users/home/Projects/panda-force/public/app.js",
      lineStart: 186,
      lineEnd: 199,
    });
    expect(parseFileReference("https://example.com/docs")).toBeNull();
    expect(html).toContain('class="file-citation"');
    expect(html).toContain('data-file-reference="/Users/home/Projects/panda-force/public/app.js"');
    expect(html).toContain('data-file-line-start="186"');
    expect(html).toContain('data-file-line-end="199"');
    expect(html).toContain('href="https://example.com/docs" target="_blank" rel="noopener noreferrer"');
  });

  test("previews local files without line numbers and preserves sandbox links", () => {
    const html = renderAssistantMarkdown("[report](sandbox:/tmp/generated%20report.pdf) [source](/tmp/source.ts:12)", {
      cwd: "/tmp/project",
    });
    expect(parseFileReference("sandbox:/tmp/generated%20report.pdf")).toEqual({
      path: "/tmp/generated%20report.pdf",
      lineStart: null,
      lineEnd: null,
    });
    expect(localDownloadUrl("/tmp/generated%20report.pdf", "/tmp/project")).toBe(
      "/api/files/download?path=%2Ftmp%2Fgenerated%2520report.pdf&cwd=%2Ftmp%2Fproject",
    );
    expect(html).toContain('class="file-citation"');
    expect(html).toContain('data-file-reference="/tmp/generated%20report.pdf"');
    expect(html).toContain('href="#file-reference"');
    expect(html).toContain('data-file-cwd="/tmp/project"');
    expect(html).not.toContain("download=");
    expect(html).toContain(
      'class="file-citation" href="#file-reference" data-file-reference="/tmp/source.ts" data-file-line-start="12"',
    );
  });

  test("routes local Markdown images through the authenticated image endpoint", () => {
    const html = renderAssistantMarkdown("![Screenshot](/tmp/codex-preview.png)", { cwd: "/tmp/project" });
    expect(isImageReference("/tmp/codex-preview.png")).toBe(true);
    expect(localImageUrl("/tmp/codex-preview.png", "/tmp/project")).toBe(
      "/api/images/local?path=%2Ftmp%2Fcodex-preview.png&cwd=%2Ftmp%2Fproject",
    );
    expect(html).toContain('class="message-image-button"');
    expect(html).toContain('data-image-path="/tmp/codex-preview.png"');
    expect(html).toContain('src="/api/images/local?path=%2Ftmp%2Fcodex-preview.png&amp;cwd=%2Ftmp%2Fproject"');
    expect(html).not.toContain('src="/tmp/codex-preview.png"');
  });

  test("makes local and remote image citations viewable while normal local files open in the file preview", () => {
    const html = renderAssistantMarkdown(
      "[local](/tmp/result.webp) [remote](https://example.com/result.jpg) [code](/tmp/result.ts)",
      { cwd: "/tmp" },
    );
    expect(html).toContain('class="file-citation image-citation"');
    expect(html).toContain('data-image-src="/api/images/local?path=%2Ftmp%2Fresult.webp&amp;cwd=%2Ftmp"');
    expect(html).toContain(
      'href="https://example.com/result.jpg" target="_blank" rel="noopener noreferrer" class="image-citation"',
    );
    expect(html).toContain(
      'class="file-citation" href="#file-reference" data-file-reference="/tmp/result.ts" data-file-cwd="/tmp"',
    );
  });

  test("extracts structured agent and generated-image references", () => {
    const item = {
      type: "agentMessage",
      content: [
        { type: "output_text", text: "Rendered result" },
        { type: "output_image", image_url: { url: "/tmp/result.png" }, alt: "Result" },
        { type: "image", path: "/tmp/second.webp" },
      ],
    };
    expect(itemImageReferences(item)).toEqual([
      { source: "/tmp/result.png", title: "Result" },
      { source: "/tmp/second.webp", title: "second.webp" },
    ]);
    expect(renderItemImages({ type: "imageGeneration", src: "https://example.com/generated" })).toContain(
      'data-image-src="https://example.com/generated"',
    );
  });

  test("uses compressed local images for tool activity and keeps original URLs for opening", () => {
    const item = { type: "imageView", imagePaths: ["/tmp/原始身份照.png"] };
    const html = renderItemImages(item, { cwd: "/tmp", thumbnail: true });
    const original = localImageUrl(item.imagePaths[0], "/tmp").replaceAll("&", "&amp;");
    expect(html).toContain(`data-image-src="${original}"`);
    expect(html).toContain(`src="${original}&amp;thumbnail=1"`);
    expect(html).toContain('data-image-title="原始身份照.png"');
    expect(renderItemImages(item, { cwd: "/tmp" })).not.toContain("thumbnail=1");
    expect(
      renderItemImages({ type: "imageView", url: "https://example.com/reference.png" }, { thumbnail: true }),
    ).not.toContain("thumbnail=1");
  });
});

test("cyclic image metadata leaves other image references available", () => {
  const cyclic: { url?: object } = {};
  cyclic.url = cyclic;
  expect(itemImageReferences({ imagePaths: [cyclic, "/workspace/diagram.png"] })).toEqual([
    { source: "/workspace/diagram.png", title: "diagram.png" },
  ]);
});

test("owned managed upload images use the same conversation preview as local and external images", () => {
  const valid = "/api/chat-materials/original?id=12345678-1234-4123-8123-123456789abc";
  const html = renderItemImages({
    type: "userMessage",
    content: [{ type: "image", url: valid, name: "my-picture.png" }],
  });
  const fragment = dom.window.document.createRange().createContextualFragment(html);
  const image = fragment.querySelector("img")!;
  expect(image.getAttribute("src")).toBe(valid);
  expect(image.getAttribute("alt")).toBe("my-picture.png");
  expect(fragment.querySelector("button")!.getAttribute("data-image-src")).toBe(valid);
  expect(fragment.querySelector("button")!.hasAttribute("data-image-path")).toBe(false);
  for (const url of [
    "/api/chat-materials/original?id=not-a-uuid",
    valid + "&extra=value",
    "/api/chat-materials/original?other=secret",
  ])
    expect(renderItemImages({ content: [{ type: "image", url }] })).toBe("");
});
