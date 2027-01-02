import { getSchema } from "@tiptap/core";
import StarterKit from "@tiptap/starter-kit";
import { documentKit } from "./document-kit.js";
import { runRichCommand, setRichHeading } from "./rich-commands.js";

const actions = ["bold", "italic", "bulletList", "orderedList", "blockquote", "undo", "redo"];
type Snapshot = { source: string; active: string[]; literal: boolean };
type Input = { source: string; label: string; placeholder: string; change(value: Snapshot): void };
/** Text only. The caller provides all labels and owns saving and navigation. */
export function compactDocument(host: HTMLElement, input: Input) {
  const extensions = [
    StarterKit.configure({
      link: false,
      underline: false,
      heading: { levels: [1, 2, 3] },
      dropcursor: false,
    }),
  ];
  const { markdown, mount } = documentKit(extensions);
  let literal = false;
  function clean(value: string) {
    if (!value) return { type: "doc", content: [{ type: "paragraph" }] };
    // Refuse lossy parses (tables, non-sequential list numbers, raw HTML,
    // unsupported links). Keep editing the unmodified Markdown in that case.
    try {
      if (!value.includes("<") && !/^\d{4,}\.\s/mu.test(value)) {
        const tree = markdown.parse(value);
        const node = getSchema(extensions).nodeFromJSON(tree);
        node.check();
        if (markdown.serialize(node.toJSON()) === value) return tree;
      }
    } catch {
      /* Preserve unsupported syntax literally. */
    }
    literal = true;
    const content = value
      .split("\n")
      .map((text) => ({ type: "paragraph", content: text ? [{ type: "text", text }] : [] }));
    return { type: "doc", content };
  }
  const editor = mount({
    element: host,
    content: clean(input.source),
    enableInputRules: literal ? false : ["heading", "bold", "italic", "bulletList", "blockquote"],
    enablePasteRules: false,
    editorProps: {
      attributes: {
        role: "textbox",
        "aria-label": input.label,
        "aria-multiline": "true",
        spellcheck: "false",
        autocapitalize: "sentences",
        autocorrect: "off",
        dir: "auto",
      },
      handleDOMEvents: {
        paste(view, e) {
          e.preventDefault();
          const text = e.clipboardData?.getData("text/plain");
          if (text && view.state.doc.textContent === "" && /\]\(|\]\[|^\d{4,}\.\s|^\s*\|/mu.test(text)) {
            literal = true;
          }
          if (text) view.dispatch(view.state.tr.insertText(text));
          return true;
        },
        drop(_view, e) {
          e.preventDefault();
          return true;
        },
      },
    },
  });
  let source = input.source;
  function changed() {
    const active = actions.filter((name) => editor.isActive(name));
    if (editor.isActive("heading")) active.push("heading");
    host.dataset.placeholder = editor.isEmpty ? input.placeholder : "";
    input.change({ source, active, literal });
  }
  editor.on("update", () => {
    source = literal ? editor.getText({ blockSeparator: "\n" }) : markdown.serialize(editor.getJSON());
    changed();
  });
  editor.on("selectionUpdate", changed);
  const ports = { image() {}, link: async () => null };
  function perform(name: string) {
    if (editor.isDestroyed || editor.view.composing) return;
    if (literal && !["undo", "redo", "blur", "focus"].includes(name)) return;
    if (name === "heading") setRichHeading(editor, editor.isActive("heading") ? 0 : 2);
    else if (actions.includes(name)) void runRichCommand(editor, name, ports);
    else if (name === "blur") editor.commands.blur();
    else if (name === "focus") editor.commands.focus();
    changed();
  }
  changed();
  return { perform, destroy: () => editor.destroy() };
}
