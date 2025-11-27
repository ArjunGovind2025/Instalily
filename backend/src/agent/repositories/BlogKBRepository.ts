import type { BlogKBEntry } from "../types";
import { loadCsvRecords } from "./csvLoader";
import { BlogKBVectorStore } from "./BlogKBVectorStore";

interface RawBlogKB {
  id: string;
  appliance_type: string;
  brand: string;
  topic: string;
  title: string;
  body: string;
  related_symptoms: string;
  related_part_ids: string;
  url: string;
}

export class BlogKBRepository {
  private entries: BlogKBEntry[];
  private vectorStore: BlogKBVectorStore | null = null;

  constructor() {
    const records = loadCsvRecords<RawBlogKB>("blog_kb.csv");
    this.entries = records.map((entry) => {
      const result: BlogKBEntry = {
        id: entry.id,
        appliance_type: entry.appliance_type,
        brand: entry.brand,
        topic: entry.topic,
        title: entry.title,
        body: entry.body,
        related_symptoms: entry.related_symptoms
          ? entry.related_symptoms.split(",").map((s) => s.trim()).filter(Boolean)
          : [],
        related_part_ids: entry.related_part_ids
          ? entry.related_part_ids.split(",").map((id) => id.trim()).filter(Boolean)
          : [],
        url: entry.url,
      };
      
      return result;
    });
  }

  /**
   * Initialize vector search capabilities
   */
  async initializeVectorSearch(vectorStore?: BlogKBVectorStore): Promise<void> {
    if (vectorStore) {
      this.vectorStore = vectorStore;
      await this.vectorStore.initialize(this.entries);
      console.log("[BlogKBRepository] Vector store initialized");
    }
  }

  /**
   * Search for blog entries using vector search
   * Falls back to keyword search if vector store is not initialized
   */
  async search(
    query: string,
    brand?: string,
    applianceType?: string,
    limit: number = 5
  ): Promise<BlogKBEntry[]> {
    // Use vector search if available
    if (this.vectorStore && this.vectorStore.isInitialized()) {
      try {
        console.log(`[BlogKBRepository] Using vector search for query: "${query}"`);
        const results = await this.vectorStore.search(query, applianceType, brand, limit);
        
        // Filter by minimum similarity threshold (0.7)
        const filteredResults = results.filter((r) => r.score >= 0.7);
        
        if (filteredResults.length > 0) {
          console.log(`[BlogKBRepository] Vector search found ${filteredResults.length} matches`);
          return filteredResults.map((r) => r.entry);
        } else {
          console.log(`[BlogKBRepository] Vector search found matches but below threshold, falling back to keyword search`);
        }
      } catch (error) {
        console.warn("[BlogKBRepository] Vector search failed, falling back to keyword search:", error);
      }
    }
    
    // Fallback to keyword-based search
    console.log(`[BlogKBRepository] Using keyword search for query: "${query}"`);
    const queryLower = query.toLowerCase();
    
    const matches = this.entries.filter((entry) => {
      // Appliance type matching
      if (applianceType && entry.appliance_type !== "ALL") {
        const normalizedApplianceType = applianceType.toLowerCase();
        const entryApplianceType = entry.appliance_type.toLowerCase();
        if (normalizedApplianceType !== entryApplianceType) {
          return false;
        }
      }
      
      // Brand matching
      if (brand && entry.brand !== "Generic" && entry.brand !== "ALL") {
        const matchesBrand =
          entry.brand.toLowerCase() === brand.toLowerCase() || entry.brand === "ALL";
        if (!matchesBrand) {
          return false;
        }
      }
      
      // Keyword matching in title, body, or related symptoms
      const searchableText = [
        entry.title,
        entry.body,
        entry.topic,
        ...entry.related_symptoms,
      ].join(" ").toLowerCase();
      
      return searchableText.includes(queryLower);
    });
    
    // Sort by relevance (title matches first, then body matches)
    return matches
      .sort((a, b) => {
        const aTitleMatch = a.title.toLowerCase().includes(queryLower);
        const bTitleMatch = b.title.toLowerCase().includes(queryLower);
        if (aTitleMatch && !bTitleMatch) return -1;
        if (!aTitleMatch && bTitleMatch) return 1;
        return 0;
      })
      .slice(0, limit);
  }

  getById(id: string): BlogKBEntry | undefined {
    return this.entries.find((e) => e.id === id);
  }

  getAll(): BlogKBEntry[] {
    return this.entries;
  }
}

