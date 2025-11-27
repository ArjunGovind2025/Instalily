import type { TroubleshootingEntry } from "../types";
import type { TroubleshootingRepository } from "../repositories/TroubleshootingRepository";

export async function searchTroubleshooting(
  repo: TroubleshootingRepository,
  symptom: string,
  brand?: string,
  applianceType?: string
): Promise<TroubleshootingEntry[]> {
  return await repo.searchBySymptom(symptom, brand, applianceType);
}

