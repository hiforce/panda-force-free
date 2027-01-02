import { Editor, type Extensions, type EditorOptions } from "@tiptap/core";
import { MarkdownManager } from "@tiptap/markdown";
import { collapseDocumentSelection } from "./rich-selection.js";

/** Both the full document surface and the embedded text profile own a single
 * Markdown serializer configured with exactly the same schema as the editor. */
export function documentKit(extensions: Extensions) {
  const markdown = new MarkdownManager({ extensions });
  function mount(options: Partial<EditorOptions>, extras: Extensions = []) {
    return new Editor({
      ...options,
      extensions: [...extensions, ...extras],
      injectCSS: false,
      autofocus: false,
      editorProps: { handleKeyDown: collapseDocumentSelection, ...options.editorProps },
    });
  }
  return { markdown, mount };
}
