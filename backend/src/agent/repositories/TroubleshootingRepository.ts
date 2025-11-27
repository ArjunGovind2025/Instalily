import type { TroubleshootingEntry } from "../types";
import { loadCsvRecords } from "./csvLoader";
import { TroubleshootingVectorStore } from "./TroubleshootingVectorStore";

interface RawTroubleshooting {
  id: string;
  appliance_type: string;
  brand: string;
  symptom: string;
  title: string;
  content: string;
  likely_part_ids: string;
  severity?: string;
  safety_notes?: string;
  referenced_components?: string;
  reference_url?: string;
  repair_video_url?: string;
}

interface RawBlogEntry {
  id: string;
  appliance_type: string;
  brand: string;
  topic: string;
  title: string;
  body: string;
  related_symptoms?: string;
  related_part_ids?: string;
  url: string;
}

export class TroubleshootingRepository {
  private entries: TroubleshootingEntry[];
  private vectorStore: TroubleshootingVectorStore | null = null;

  constructor() {
    const records = loadCsvRecords<RawTroubleshooting>("troubleshooting.csv");
    this.entries = records.map((entry) => {
      const result: TroubleshootingEntry = {
        id: entry.id,
        appliance_type: entry.appliance_type,
        brand: entry.brand,
        symptom: entry.symptom,
        title: entry.title,
        content: entry.content,
        likely_part_ids: entry.likely_part_ids
          ? entry.likely_part_ids.split(",").map((id) => id.trim())
          : [],
      };
      
      // Only add optional fields if they have values
      if (entry.severity) result.severity = entry.severity;
      if (entry.safety_notes) result.safety_notes = entry.safety_notes;
      if (entry.referenced_components) result.referenced_components = entry.referenced_components;
      if (entry.reference_url) result.reference_url = entry.reference_url;
      if (entry.repair_video_url) result.repair_video_url = entry.repair_video_url;
      
      return result;
    });

    // Merge refrigerator / washer blog posts into troubleshooting corpus
    const blogRecords = loadCsvRecords<RawBlogEntry>("blog_kb.csv");
    const blogEntries: TroubleshootingEntry[] = blogRecords
      .filter((entry) => {
        const appliance = entry.appliance_type?.toLowerCase() ?? "";
        return appliance.includes("refrigerator") || appliance.includes("fridge") || appliance.includes("washer");
      })
      .map((entry) => {
        const relatedSymptoms = entry.related_symptoms?.split(",").map((s) => s.trim()).filter(Boolean) ?? [];
        const relatedPartIds = entry.related_part_ids
          ? entry.related_part_ids.split(",").map((id) => id.trim()).filter(Boolean)
          : [];

        return {
          id: `blog_${entry.id}`,
          appliance_type: entry.appliance_type || "ALL",
          brand: entry.brand || "ALL",
          symptom:
            relatedSymptoms[0] ??
            (entry.topic ? `${entry.topic}` : entry.title || "Blog troubleshooting guide"),
          title: entry.title || entry.topic || "PartSelect Blog Guide",
          content: `${entry.body}\n\n(Source: PartSelect Blog)`,
          likely_part_ids: relatedPartIds,
          reference_url: entry.url,
        };
      });

    if (blogEntries.length) {
      this.entries.push(...blogEntries);
    }
  }

  /**
   * Initialize vector search capabilities
   */
  async initializeVectorSearch(vectorStore?: TroubleshootingVectorStore): Promise<void> {
    if (vectorStore) {
      this.vectorStore = vectorStore;
      await this.vectorStore.initialize(this.entries);
      console.log("[TroubleshootingRepository] Vector store initialized");
    }
  }

  /**
   * Search for troubleshooting entries by symptom using vector search
   * Falls back to keyword search if vector store is not initialized
   */
  async searchBySymptom(symptom: string, brand?: string, applianceType?: string): Promise<TroubleshootingEntry[]> {
    // Use vector search if available - retrieve more candidates for RAG
    if (this.vectorStore && this.vectorStore.isInitialized()) {
      try {
        console.log(`[TroubleshootingRepository] Using vector search for symptom: "${symptom}"`);
        // Retrieve top 10 candidates for LLM to choose from
        const results = await this.vectorStore.search(symptom, applianceType, brand, 10);
        
        // Use a lower threshold (0.6) to get more candidates for LLM selection
        const filteredResults = results.filter((r) => r.score >= 0.6);
        
        if (filteredResults.length > 0) {
          console.log(`[TroubleshootingRepository] Vector search found ${filteredResults.length} candidates for RAG`);
          return filteredResults.map((r) => r.entry);
        } else {
          console.log(`[TroubleshootingRepository] Vector search found matches but below threshold, falling back to keyword search`);
        }
      } catch (error) {
        console.warn("[TroubleshootingRepository] Vector search failed, falling back to keyword search:", error);
      }
    }
    
    // Fallback to keyword-based search
    console.log(`[TroubleshootingRepository] Using keyword search for symptom: "${symptom}"`);
    const needle = symptom.toLowerCase().trim();
    
    // Extract key symptom words (remove common stop words)
    const stopWords = new Set(["my", "is", "the", "a", "an", "what", "should", "i", "do", "how", "to", "fix", "it", "this", "that", "not", "getting", "enough", "too", "are"]);
    const symptomWords = needle
      .split(/\s+/)
      .filter(word => word.length > 2 && !stopWords.has(word));
    
    // Extract core symptom concepts (key terms that define the issue)
    const coreSymptomTerms = new Set<string>();
    symptomWords.forEach(word => {
      // Add the word itself
      coreSymptomTerms.add(word);
      // Add common variations
      if (word === "cold" || word === "cooling") coreSymptomTerms.add("temperature");
      if (word === "leak" || word === "leaking") coreSymptomTerms.add("water");
      if (word === "start" || word === "starting") coreSymptomTerms.add("power");
      if (word === "noise" || word === "noisy") coreSymptomTerms.add("sound");
    });
    
    const matches = this.entries.filter((entry) => {
      // Appliance type matching: CRITICAL - must match or reject
      if (applianceType) {
        const normalizedApplianceType = applianceType.toLowerCase();
        const entryApplianceType = entry.appliance_type.toLowerCase();
        if (normalizedApplianceType !== entryApplianceType) {
          return false; // Reject if appliance types don't match
        }
      }
      
      // Brand matching: allow "ALL" brand entries when no brand specified, or exact match
      const matchesBrand = brand
        ? entry.brand.toLowerCase() === brand.toLowerCase() || entry.brand === "ALL"
        : true; // If no brand specified, match all brands including "ALL"
      
      if (!matchesBrand) return false;
      
      const entrySymptomLower = entry.symptom.toLowerCase();
      const entryWords = entrySymptomLower.split(/\s+/);
      
      // STRICT MATCHING: Require semantic similarity, not just word overlap
      // 1. Exact phrase match (bidirectional) - highest priority
      if (entrySymptomLower === needle || needle === entrySymptomLower) {
        return true;
      }
      
      // 2. One contains the other (but be more strict)
      if (entrySymptomLower.includes(needle) || needle.includes(entrySymptomLower)) {
        // Only accept if it's a substantial match (not just a single word)
        const matchLength = Math.min(needle.length, entrySymptomLower.length);
        if (matchLength >= 10) { // Require at least 10 characters of overlap
          return true;
        }
      }
      
      // 3. Core symptom term matching - require multiple matching terms or strong semantic match
      const matchingCoreTerms = Array.from(coreSymptomTerms).filter(term => 
        entryWords.some(entryWord => 
          entryWord.includes(term) || term.includes(entryWord)
        )
      );
      
      // Require at least 2 matching core terms OR a very strong single match
      if (matchingCoreTerms.length >= 2) {
        return true;
      }
      
      // 4. Strong semantic matches (specific symptom pairs)
      const semanticMatches: [string[], string[]][] = [
        [["cold", "cooling", "temperature", "warm"], ["cold", "cooling", "temperature", "freezing", "warm"]],
        [["leak", "leaking", "water"], ["leak", "leaking", "water", "drip"]],
        [["start", "starting", "power"], ["start", "starting", "power", "turn"]],
        [["noise", "noisy", "sound"], ["noise", "noisy", "sound", "loud"]],
        [["ice", "maker"], ["ice", "maker", "dispenser"]],
        [["drain", "draining"], ["drain", "draining", "water"]],
      ];
      
      for (const [queryTerms, entryTermVariants] of semanticMatches) {
        const hasQueryTerm = queryTerms.some(term => needle.includes(term));
        const hasEntryTerm = entryTermVariants.some(term => entrySymptomLower.includes(term));
        if (hasQueryTerm && hasEntryTerm) {
          return true;
        }
      }
      
      return false; // Default: no match
    });
    
    // Sort matches by specificity: longer, more complete symptom descriptions first
    // This ensures "Fridge and Freezer are too warm" comes before "Fridge too warm"
    return matches.sort((a, b) => {
      const aLower = a.symptom.toLowerCase();
      const bLower = b.symptom.toLowerCase();
      
      // Exact match gets highest priority
      if (aLower === needle) return -1;
      if (bLower === needle) return 1;
      
      // Longer symptom descriptions (more specific) come first
      if (aLower.length !== bLower.length) {
        return bLower.length - aLower.length;
      }
      
      // If same length, prefer the one that contains more words from the query
      const needleWords = needle.split(/\s+/);
      const aWordMatches = needleWords.filter(word => aLower.includes(word)).length;
      const bWordMatches = needleWords.filter(word => bLower.includes(word)).length;
      
      return bWordMatches - aWordMatches;
    });
  }

  getAll(): TroubleshootingEntry[] {
    return this.entries;
  }
}

