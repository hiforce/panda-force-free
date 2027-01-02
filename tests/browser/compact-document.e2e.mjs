import "../../scripts/build/compact-editor.mjs";
import { chromium } from "playwright";
import fs from "node:fs";
import assert from "node:assert/strict";
const { code, digest } = JSON.parse(fs.readFileSync("dist/document-kit/compact.json"));
const browser = await chromium.launch({ executablePath: process.env.CHROME_EXECUTABLE });
try {
  const page = await browser.newPage({ viewport: { width: 360, height: 620 } });
  let calls = 0;
  await page.route("**/*", (r) => {
    calls++;
    return r.abort();
  });
  const errors = [];
  page.on("pageerror", (err) => errors.push(err.message));
  await page.setContent(
    `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'sha256-${digest}';"><main></main><script>${code}</script>`,
  );
  const mount = (source) =>
    page.evaluate((source) => {
      window.kit?.destroy();
      window.kit = window.compactDocument(document.querySelector("main"), {
        source,
        label: "Test",
        placeholder: "",
        change: (s) => (window.snapshot = s),
      });
    }, source);
  await mount("## Hello\n\n**world**\n\n- One\n- Two");
  assert.equal(await page.locator("h2").innerText(), "Hello");
  assert.equal(await page.locator("li").count(), 2);
  assert.equal(await page.locator("strong").innerText(), "world");
  await page.locator("[contenteditable]").click();
  await page.keyboard.press("Control+End");
  await page.keyboard.insertText("语言");
  const text = await page.evaluate(() => window.snapshot.source);
  assert.ok(text.includes("语言") && text.includes("**world**"));
  await page.evaluate(() => window.kit.perform("undo"));
  assert.ok(!(await page.evaluate(() => window.snapshot.source)).includes("语言"));
  await page.evaluate(() => window.kit.perform("redo"));
  assert.ok((await page.evaluate(() => window.snapshot.source)).includes("语言"));
  await mount(text);
  assert.equal(await page.locator("li").count(), 2);
  await mount(
    '<img src="https://invalid.invalid/p">\n[abc](https://invalid.invalid)\n\n![z](https://invalid.invalid/p)',
  );
  await page.evaluate(() => {
    const d = new DataTransfer();
    d.setData("text/html", '<img src="https://invalid.invalid/p">');
    d.setData("text/plain", "paste ok");
    document
      .querySelector("[contenteditable]")
      .dispatchEvent(new ClipboardEvent("paste", { clipboardData: d, bubbles: true, cancelable: true }));
  });
  assert.ok((await page.evaluate(() => window.snapshot.source)).includes("paste ok"));
  assert.equal(await page.locator("a,img,iframe").count(), 0);
  await mount("");
  await page.locator("[contenteditable]").focus();
  await page.keyboard.insertText("第一段");
  await page.evaluate(() => window.kit.perform("heading"));
  assert.equal(await page.locator("h2").innerText(), "第一段");
  await mount(await page.evaluate(() => window.snapshot.source));
  assert.equal(await page.locator("h2").innerText(), "第一段");
  for (const original of [
    "1998. 出生\n2016. 入学\n2025. 毕业",
    "导语\n\n| key | value |\n| --- | --- |\n| 姓名 | 王 |\n\n结束",
    "[abc](https://sample.invalid)",
  ]) {
    await mount("");
    await page.evaluate((source) => {
      const d = new DataTransfer();
      d.setData("text/plain", source);
      document
        .querySelector("[contenteditable]")
        .dispatchEvent(new ClipboardEvent("paste", { clipboardData: d, bubbles: true, cancelable: true }));
    }, original);
    let saved = await page.evaluate(() => window.snapshot.source);
    assert.equal(saved, original);
    for (let i = 0; i < 2; i++) {
      await mount(saved);
      await page.locator("[contenteditable]").focus();
      await page.keyboard.press("Control+Home");
      await page.keyboard.insertText("补");
      const next = await page.evaluate(() => window.snapshot.source);
      assert.equal(next, "补" + saved);
      saved = next;
    }
  }
  assert.equal(calls, 0);
  assert.deepEqual(errors, []);
  console.log("heading, list, bold, input, undo, redo, reload and zero network OK");
} finally {
  await browser.close();
}
