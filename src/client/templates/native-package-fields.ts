type NativePackageLabels = {
  name: Readonly<Record<string, string>>;
  description: Readonly<Record<string, string>>;
};

type NativePackageField = "id" | "version" | "name" | "description" | "publisher";

/** Import forms edit the English labels while preserving translations from the package. */
export function captureNativePackageFields(labels: NativePackageLabels, read: (field: NativePackageField) => string) {
  return {
    id: read("id").trim(),
    version: read("version").trim(),
    name: { ...labels.name, en: read("name").trim() },
    description: { ...labels.description, en: read("description").trim() },
    publisher: read("publisher").trim(),
  };
}
