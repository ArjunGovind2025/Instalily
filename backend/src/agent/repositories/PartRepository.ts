import type { Part } from "../types";
import { loadCsvRecords } from "./csvLoader";
import { TFIDFSearch } from "./searchUtils";
import { PartVectorStore } from "./VectorStore";

interface RawPart {
  part_id: string;
  mpn_id: string;
  title: string;
  description: string;
  appliance_type: string;
  brand: string;
  price: string;
  availability: string;
  install_difficulty?: string;
  install_time_minutes?: string;
  symptoms: string;
  product_url: string;
  install_video_url: string;
}

export class PartRepository {
  private parts: Part[];
  private tfidfSearch: TFIDFSearch | null = null;
  private vectorStore: PartVectorStore | null = null;
  private searchInitialized: boolean = false;

  constructor() {
    const records = loadCsvRecords<RawPart>("parts.csv");
    this.parts = records.map((record) => ({
      ...record,
      price: Number(record.price),
      install_difficulty: record.install_difficulty || undefined,
      install_time_minutes: record.install_time_minutes
        ? Number(record.install_time_minutes)
        : null,
      symptoms: record.symptoms
        ? record.symptoms.split(",").map((s) => s.trim().toLowerCase())
        : [],
    }));
  }

  /**
   * Initialize advanced search capabilities (TF-IDF and vector search)
   * Should be called after construction, once or lazily
   */
  async initializeSearch(vectorStore?: PartVectorStore): Promise<void> {
    if (this.searchInitialized) return;

    console.log("[PartRepository] Initializing search capabilities...");
    
    // Initialize TF-IDF search (synchronous, fast)
    this.tfidfSearch = new TFIDFSearch(this.parts);
    console.log("[PartRepository] TF-IDF search initialized");

    // Initialize vector store (async, may take time)
    if (vectorStore) {
      this.vectorStore = vectorStore;
      await this.vectorStore.initialize(this.parts);
      console.log("[PartRepository] Vector store initialized");
    }

    this.searchInitialized = true;
  }

  getById(partId: string): Part | undefined {
    return this.parts.find((part) => part.part_id === partId);
  }

  listByIds(partIds: string[]): Part[] {
    const set = new Set(partIds);
    return this.parts.filter((part) => set.has(part.part_id));
  }

  searchBySymptom(symptom: string, brand?: string): Part[] {
    const normalized = symptom.toLowerCase();

    // Symptom synonym map: map user queries to known symptom keywords
    const symptomSynonyms: Record<string, string[]> = {
      "not getting cold": ["too warm", "fridge too warm", "not cold", "warm"],
      "not getting cold enough": ["too warm", "fridge too warm", "not cold", "warm"],
      "not cooling": ["too warm", "fridge too warm", "not cold", "warm"],
      "not cold enough": ["too warm", "fridge too warm", "not cold", "warm"],
      "too warm": ["too warm", "fridge too warm", "not cold", "warm"],
      "warm": ["too warm", "fridge too warm", "not cold", "warm"],
      "not freezing": ["freezer too warm", "freezer section too warm", "not freezing"],
      "not making ice": ["ice maker not making ice", "not making ice", "ice maker won't dispense ice"],
      "leaking": ["leaking"],
      "not working": ["will not start", "not working"],
      "broken": ["will not start", "not working"],
    };

    // Find matching synonyms
    const searchTerms: string[] = [normalized];
    for (const [key, synonyms] of Object.entries(symptomSynonyms)) {
      if (normalized.includes(key) || key.includes(normalized)) {
        searchTerms.push(...synonyms);
      }
    }

    return this.parts.filter((part) => {
      const matchesSymptom = part.symptoms.some((s) => {
        const symptomLower = s.toLowerCase();
        return searchTerms.some((term) =>
          symptomLower.includes(term) || term.includes(symptomLower)
        );
      });
      const matchesBrand = brand
        ? part.brand.toLowerCase() === brand.toLowerCase()
        : true;
      return matchesSymptom && matchesBrand;
    });
  }

  /**
   * Hybrid search with priority: Exact Match > TF-IDF > Vector Search
   * Always prioritizes direct matches and TF-IDF over semantic search
   */
  async searchByKeyword(term: string, limit: number = 10): Promise<Part[]> {
    const needle = term.toLowerCase().trim();
    
    // Priority 1: Exact matches (part ID, exact title match)
    const exactMatches: Part[] = [];
    const partIdMatch = /PS\d{5,}/i.exec(term);
    if (partIdMatch) {
      const part = this.getById(partIdMatch[0].toUpperCase());
      if (part) {
        exactMatches.push(part);
      }
    }

    // Check for exact title matches
    this.parts.forEach((part) => {
      const titleLower = part.title.toLowerCase();
      // Check if query contains the full title, or title contains the query
      if (needle.includes(titleLower) || titleLower.includes(needle)) {
        if (titleLower === needle || needle === titleLower) {
          // Exact match
          if (!exactMatches.find((p) => p.part_id === part.part_id)) {
            exactMatches.push(part);
          }
        }
      }
    });

    // If we have good exact matches, return them
    if (exactMatches.length > 0 && exactMatches.length >= limit) {
      return exactMatches.slice(0, limit);
    }

    // Priority 2: TF-IDF search (if initialized)
    let tfidfResults: Array<{ part: Part; score: number }> = [];
    if (this.tfidfSearch) {
      tfidfResults = this.tfidfSearch.search(term, limit * 2); // Get more results for filtering
      
      // Filter out exact matches we already have
      const exactMatchIds = new Set(exactMatches.map((p) => p.part_id));
      tfidfResults = tfidfResults.filter((r) => !exactMatchIds.has(r.part.part_id));
    }

    // If TF-IDF found good results, prioritize them
    if (tfidfResults.length > 0) {
      const combined = [...exactMatches, ...tfidfResults.map((r) => r.part)];
      if (combined.length >= limit) {
        return combined.slice(0, limit);
      }
    }

    // Priority 3: Vector search (semantic, only if TF-IDF didn't find enough)
    let vectorResults: Array<{ part: Part; score: number }> = [];
    if (this.vectorStore && this.vectorStore.isInitialized()) {
      try {
        vectorResults = await this.vectorStore.search(term, limit * 2);
        
        // Filter out results we already have
        const existingIds = new Set([
          ...exactMatches.map((p) => p.part_id),
          ...tfidfResults.map((r) => r.part.part_id),
        ]);
        vectorResults = vectorResults.filter((r) => !existingIds.has(r.part.part_id));
      } catch (error) {
        console.warn("[PartRepository] Vector search failed:", error);
      }
    }

    // Combine all results: exact matches first, then TF-IDF, then vector
    const allResults: Part[] = [
      ...exactMatches,
      ...tfidfResults.map((r) => r.part),
      ...vectorResults.map((r) => r.part),
    ];

    // Fallback to simple string matching if no advanced search worked
    if (allResults.length === 0) {
      return this.parts.filter(
        (part) =>
          part.title.toLowerCase().includes(needle) ||
          part.description.toLowerCase().includes(needle) ||
          part.part_id.toLowerCase().includes(needle)
      ).slice(0, limit);
    }

    return allResults.slice(0, limit);
  }

  /**
   * Synchronous version for backward compatibility
   * Uses simple string matching (fallback behavior)
   */
  searchByKeywordSync(term: string): Part[] {
    const needle = term.toLowerCase();
    return this.parts.filter(
      (part) =>
        part.title.toLowerCase().includes(needle) ||
        part.description.toLowerCase().includes(needle) ||
        part.part_id.toLowerCase().includes(needle)
    );
  }

  getAll(): Part[] {
    return this.parts;
  }
}

