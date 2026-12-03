/** Resolve runtime-computed static paths using the manifest embedded by a CDN build. */
export function staticAssetUrl(path: string): string {
  const data = globalThis.document?.getElementById("pandaStaticAssets")?.textContent;
  if (!data) return path;
  const urls: Record<string, string> = JSON.parse(data);
  return urls[path.split(/[?#]/)[0]] || path;
}
