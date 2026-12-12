export interface CreativeToolProfile {
  commands?: readonly string[];
  node?: readonly string[];
  python?: readonly string[];
}

export interface CreativeReviewedPlugin {
  id: string;
  profiles: readonly string[];
}

export interface CreativeToolchainManifest {
  schema: number;
  reviewedPlugins: readonly CreativeReviewedPlugin[];
  profiles: Record<string, CreativeToolProfile>;
  platforms: {
    rocky9?: Record<string, readonly string[]>;
    [platform: string]: Record<string, readonly string[]> | undefined;
  };
  fonts: Record<string, readonly string[]>;
}

export interface CreativePackageManifest {
  dependencies: Record<string, string>;
}

export function validate(
  manifest?: CreativeToolchainManifest,
  pkg?: CreativePackageManifest,
): CreativeToolchainManifest;

export function inputDigest(root?: string): string;
