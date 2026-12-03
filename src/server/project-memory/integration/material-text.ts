import { MaterialTextError } from "../../materials/contracts.js";
import { ImageTextRecognizer, imageTextRevision, isRasterTextSource } from "../../materials/image-text.js";
import { MaterialTextWorkers } from "../../materials/workers.js";
import type { MemoryMaterialText } from "../material-text-port.js";

export function memoryMaterialText(): MemoryMaterialText {
  const workers = new MaterialTextWorkers(1);
  const ocr = new ImageTextRecognizer();
  return {
    imageRevision: imageTextRevision,
    supportsImage: isRasterTextSource,
    language: () => ocr.language(),
    readImage: (bytes, language, locale) => ocr.read(bytes, language, locale),
    async readDocument(name, bytes) {
      try {
        return await workers.readSections(name, bytes);
      } catch (error) {
        if (!(error instanceof MaterialTextError) || error.code === "busy") throw error;
        return undefined;
      }
    },
    async close() {
      ocr.close();
      await workers.close();
    },
  };
}
