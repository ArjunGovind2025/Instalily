import type { Model } from "../types";
import { loadCsvRecords } from "./csvLoader";

export class ModelRepository {
  private models: Model[];

  constructor() {
    this.models = loadCsvRecords<Model>("models.csv");
  }

  getById(modelId: string): Model | undefined {
    return this.models.find((model) => model.model_id === modelId);
  }

  searchByKeyword(term: string): Model[] {
    const needle = term.toLowerCase();
    return this.models.filter(
      (model) =>
        model.model_id.toLowerCase().includes(needle) ||
        model.model_name.toLowerCase().includes(needle)
    );
  }

  getAll(): Model[] {
    return this.models;
  }
}

