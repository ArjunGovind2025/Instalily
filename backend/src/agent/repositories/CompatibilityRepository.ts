import type { CompatibilityRecord, CompatibilityResult, Part, Model } from "../types";
import { loadCsvRecords } from "./csvLoader";

/**
 * Simple in-memory compatibility index backed by the canonical
 * `data3/compatibility.csv` file.
 *
 * CSV shape (data3):
 * - model_id
 * - part_id
 * - source (ignored here)
 * - note   (ignored here)
 */
export class CompatibilityRepository {
  private compatMap: Map<string, Set<string>> = new Map();

  constructor() {
    const records = loadCsvRecords<CompatibilityRecord>("compatibility.csv");
    records.forEach((record) => {
      if (!this.compatMap.has(record.model_id)) {
        this.compatMap.set(record.model_id, new Set());
      }
      this.compatMap.get(record.model_id)!.add(record.part_id);
    });
  }

  isCompatible(modelId: string, partId: string): boolean {
    return this.compatMap.get(modelId)?.has(partId) ?? false;
  }

  /**
   * Get all compatible part IDs for a given model.
   */
  getCompatiblePartIds(modelId: string): string[] {
    const partIds = this.compatMap.get(modelId);
    return partIds ? Array.from(partIds) : [];
  }

  /**
   * Helper to build a CompatibilityResult object given optional
   * model + part lookups.
   */
  buildResult(model: Model | undefined, part: Part | undefined): CompatibilityResult {
    if (!model || !part) {
      return {
        part: part ?? null,
        model: model ?? null,
        isCompatible: false,
      };
    }

    return {
      part,
      model,
      isCompatible: this.isCompatible(model.model_id, part.part_id),
    };
  }
}


