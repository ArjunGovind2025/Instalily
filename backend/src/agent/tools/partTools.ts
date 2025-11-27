import type { Part } from "../types";
import type { PartRepository } from "../repositories/PartRepository";

export async function searchParts(
  repo: PartRepository,
  query: string
): Promise<Part[]> {
  if (!query) {
    return repo.getAll().slice(0, 5);
  }
  // Use async hybrid search (exact match > TF-IDF > vector)
  return await repo.searchByKeyword(query, 5);
}

export async function getPartById(
  repo: PartRepository,
  partId: string
): Promise<Part | undefined> {
  return repo.getById(partId);
}

