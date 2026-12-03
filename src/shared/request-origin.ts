interface RequestOrigin {
  hostHeader?: string;
  origin?: string;
  fetchSite?: string | string[];
  expectedOrigin?: string | null;
  allowCrossSiteNavigation?: boolean;
}

/** Compare parsed origins while allowing callers to retain their credential-specific policy. */
export function matchesRequestOrigin({
  hostHeader,
  origin,
  fetchSite = undefined,
  expectedOrigin = null,
  allowCrossSiteNavigation = false,
}: RequestOrigin) {
  if (!hostHeader || (fetchSite === "cross-site" && !allowCrossSiteNavigation)) return false;
  try {
    if (expectedOrigin && hostHeader.toLowerCase() !== new URL(expectedOrigin).host.toLowerCase()) return false;
    if (!origin) return true;
    const parsed = new URL(origin);
    if (!["http:", "https:"].includes(parsed.protocol) || parsed.origin !== origin) return false;
    return expectedOrigin ? parsed.origin === expectedOrigin : parsed.host.toLowerCase() === hostHeader.toLowerCase();
  } catch {
    return false;
  }
}
