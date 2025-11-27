import type { Model } from "../types";
import type { ModelRepository } from "../repositories/ModelRepository";

export async function getModelById(
  repo: ModelRepository,
  modelId: string
): Promise<Model | undefined> {
  return repo.getById(modelId);
}

export async function searchModels(
  repo: ModelRepository,
  query: string
): Promise<Model[]> {
  if (!query) {
    return repo.getAll();
  }
  return repo.searchByKeyword(query);
}

