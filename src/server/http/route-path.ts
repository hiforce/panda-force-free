export type RouteParameters = Readonly<Record<string, string | undefined>>;

/** Match named path segments without URL decoding, including one optional trailing parameter. */
export function routePath(template: string, validators: Readonly<Record<string, (segment: string) => boolean>> = {}) {
  if (!template.startsWith("/")) throw new Error("Route path must be absolute");
  const segments = template.slice(1).split("/");
  const names = new Set<string>();
  const parts = segments.map((segment, index) => {
    if (!segment.startsWith(":")) return { literal: segment };
    const match = /^:([a-zA-Z][a-zA-Z0-9_]*)(\?)?$/.exec(segment);
    if (!match || names.has(match[1]!) || (match[2] && index !== segments.length - 1))
      throw new Error("Invalid route path parameter: " + segment);
    const name = match[1]!;
    names.add(name);
    return { name, optional: Boolean(match[2]) };
  });
  const minimum = parts.length - Number(parts.at(-1)?.optional === true);
  return (pathname: string): RouteParameters | null => {
    if (!pathname.startsWith("/")) return null;
    const values = pathname.slice(1).split("/");
    if (values.length < minimum || values.length > parts.length) return null;
    const params: Record<string, string | undefined> = Object.create(null);
    for (const [index, part] of parts.entries()) {
      const value = values[index];
      if (part.literal !== undefined) {
        if (value !== part.literal) return null;
      } else {
        const name = part.name!;
        if (value === undefined && part.optional) continue;
        if (!value || (Object.hasOwn(validators, name) && !validators[name]!(value))) return null;
        params[name] = value;
      }
    }
    return params;
  };
}
