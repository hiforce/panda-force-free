import { createHash } from "node:crypto";
import { SearchError, SEARCH_LIMITS, type AnalyzerPackage } from "../../../shared/search/contracts.js";
import { analyzerPackage } from "../../../shared/search/validation.js";
import { FilePackageContent } from "../../packages/content-store.js";
import { ENGLISH_ANALYZER } from "./english.js";
import { analyzerDigest, createAnalyzer } from "./registry.js";

type AnalyzerReview = {
  packages: AnalyzerPackage[];
  origin: Record<string, unknown>;
};

type AnalyzerEntry = { reference: string; descriptor: AnalyzerPackage };

export type AnalyzerRow = { reference: string; descriptor: string };
export const englishAnalyzerReference = "panda.english@1.0.0";
const reference = (descriptor: AnalyzerPackage) => descriptor.id + "@" + descriptor.version;
const reviewDigest = (value: AnalyzerReview) => createHash("sha256").update(JSON.stringify(value)).digest("hex");

export function readAnalyzerRow(row: AnalyzerRow): AnalyzerEntry {
  return { reference: row.reference, descriptor: analyzerPackage(JSON.parse(row.descriptor)) };
}

export function analyzerInstallation(entries: readonly AnalyzerEntry[], packages: readonly AnalyzerPackage[]) {
  const installed = new Map(entries.map(({ reference, descriptor }) => [reference, descriptor]));
  if (new Set([...installed.keys(), ...packages.map(reference)]).size > SEARCH_LIMITS.analyzers)
    throw new SearchError("limit", 409);

  const additions: AnalyzerRow[] = [];
  for (const descriptor of packages) {
    const ref = reference(descriptor);
    const previous = installed.get(ref);
    if (previous) {
      if (analyzerDigest(previous) !== analyzerDigest(descriptor)) throw new SearchError("conflict", 409);
      continue;
    }
    installed.set(ref, descriptor);
    additions.push({ reference: ref, descriptor: JSON.stringify(descriptor) });
  }
  return additions;
}

export class AnalyzerPackageContent {
  private readonly files: FilePackageContent<AnalyzerReview>;

  constructor(root: string) {
    this.files = new FilePackageContent<AnalyzerReview>(root, {
      maxBytes: 2 * 1024 * 1024,
      encode: async (value) => Buffer.from(JSON.stringify(value)),
      decode: async (bytes) => {
        const value = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
        if (
          !Array.isArray(value.packages) ||
          value.packages.length > SEARCH_LIMITS.analyzers ||
          !value.origin ||
          typeof value.origin !== "object"
        )
          throw new SearchError("invalidInput");
        return { packages: value.packages.map(analyzerPackage), origin: value.origin };
      },
      digest: reviewDigest,
    });
  }

  async seedEnglish() {
    const descriptor = analyzerPackage(ENGLISH_ANALYZER);
    const digest = await this.save({ packages: [descriptor], origin: { kind: "builtin" } });
    return { digest, descriptor: JSON.stringify(descriptor) };
  }

  async review(value: unknown, origin: Record<string, unknown>) {
    const list = Array.isArray(value) ? value : [value];
    if (!list.length || list.length > SEARCH_LIMITS.analyzers) throw new SearchError("limit");
    const packages = list.map(analyzerPackage);
    if (new Set(packages.map(reference)).size !== packages.length) throw new SearchError("invalidInput");
    const bundle = { packages, origin };
    const digest = await this.save(bundle);
    return { digest, ...bundle };
  }

  read(hash: string) {
    return this.files.read(hash);
  }

  async resolve(ref: string, hash: string) {
    const bundle = await this.read(hash);
    const descriptor = bundle.packages.find((pkg) => reference(pkg) === ref);
    if (!descriptor) throw new SearchError("configuration", 503);
    return createAnalyzer(descriptor);
  }

  private async save(bundle: AnalyzerReview) {
    await this.files.put(bundle);
    return reviewDigest(bundle);
  }
}
