// Keep wire format out of recall, training and identity decisions.
export interface ModelRequestSpec {
  capabilities?: import("./capabilities.js").ModelCapabilities;
  model: string;
  instructions: string;
  input: string;
  format?: object;
  effort?: "low" | "medium" | "high";
  outputTokens: number;
}
function checkFormat(spec: ModelRequestSpec) {
  if (spec.format && spec.capabilities && !spec.capabilities.structured) throw Error("unsupportedStructuredOutput");
}
export function responsesBody(spec: ModelRequestSpec) {
  checkFormat(spec);
  return JSON.stringify({
    model: spec.model,
    ...(spec.format ? { text: { format: spec.format } } : {}),
    ...(spec.effort && spec.capabilities?.reasoning !== false ? { reasoning: { effort: spec.effort } } : {}),
    instructions: spec.instructions,
    input: spec.input,
    store: false,
    stream: true,
    max_output_tokens: spec.outputTokens,
  });
}

// Chat Completions providers can enforce JSON objects but need the training
// schema in the system message. Local output validation remains authoritative.
export function chatBody(spec: ModelRequestSpec) {
  checkFormat(spec);
  const format = spec.format ? "\nReturn a JSON object matching " + JSON.stringify(spec.format) : "";
  return JSON.stringify({
    model: spec.model,
    messages: [
      { role: "system", content: spec.instructions + format },
      { role: "user", content: spec.input },
    ],
    ...(spec.format ? { response_format: { type: "json_object" } } : {}),
    ...(spec.capabilities?.reasoning === false
      ? {}
      : spec.effort || !spec.capabilities
        ? { reasoning_effort: spec.effort ?? "high" }
        : {}),
    ...((spec.capabilities?.thinking ?? !spec.capabilities) ? { thinking: { type: "enabled" } } : {}),
    stream: true,
    stream_options: { include_usage: true },
    max_tokens: spec.outputTokens,
  });
}
