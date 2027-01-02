// Bound incomplete lines, multi-line data and unframed JSON separately from stream lifetime.
const maxFrame = 1024 * 1024;
export function modelFrames(streaming: boolean, accept: (data: string) => void) {
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let pending = "",
    data = "",
    skipLF = false;
  function line(value: string) {
    if (!value) {
      if (data) accept(data.slice(1));
      data = "";
    } else if (value === "data" || value.startsWith("data:")) {
      data += "\n" + value.slice(value[5] === " " ? 6 : 5);
      if (data.length > maxFrame) throw Error("modelFrameLimit");
    }
  }
  function decode(text: string) {
    if (!streaming) {
      pending += text;
    } else {
      let start = 0;
      for (let i = 0; i < text.length; i++) {
        const c = text[i];
        if (skipLF && c === "\n") {
          skipLF = false;
          start = i + 1;
          continue;
        }
        skipLF = c === "\r";
        if (c !== "\r" && c !== "\n") continue;
        if (pending.length + i - start > maxFrame) throw Error("modelFrameLimit");
        line(pending + text.slice(start, i));
        pending = "";
        start = i + 1;
      }
      pending += text.slice(start);
    }
    if (pending.length > maxFrame) throw Error("modelFrameLimit");
  }
  return {
    push(chunk: Uint8Array) {
      decode(decoder.decode(chunk, { stream: true }));
    },
    finish() {
      decode(decoder.decode());
      if (!streaming) accept(pending);
      else if (data || pending.trim()) throw Error("incompleteFrame");
    },
  };
}
