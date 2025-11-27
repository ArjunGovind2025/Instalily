import type { CompatibilityResult } from "../types";
import type { CompatibilityRepository } from "../repositories/CompatibilityRepository";
import type { ModelRepository } from "../repositories/ModelRepository";
import type { PartRepository } from "../repositories/PartRepository";

export async function checkCompatibility(
  compatRepo: CompatibilityRepository,
  partRepo: PartRepository,
  modelRepo: ModelRepository,
  modelId: string,
  partId: string
): Promise<CompatibilityResult> {
  // Check compatibility.csv FIRST - this is the source of truth
  const isCompatible = compatRepo.isCompatible(modelId, partId);
  
  // Look up model (required for response)
  const model = modelRepo.getById(modelId);
  
  // Look up part (optional - we can answer compatibility even if part doesn't exist in parts.csv)
  const part = partRepo.getById(partId);
  
  // Build result with compatibility from compatibility.csv
  if (!model) {
    return {
      part: part ?? null,
      model: null,
      isCompatible: false,
    };
  }
  
  return {
    part: part ?? null,
    model,
    isCompatible, // Use compatibility.csv as source of truth
  };
}

