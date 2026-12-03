export interface RuntimeSelection {
  runtimeId: string;
  model: string;
  effort: string;
}

export function supportedEffort(values: readonly string[], preferred = "", defaultEffort = "") {
  return values.includes(preferred) ? preferred : values.includes(defaultEffort) ? defaultEffort : (values[0] ?? "");
}
