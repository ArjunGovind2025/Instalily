import { OpenAIEmbeddings } from "@langchain/openai";
import type { EmbeddingsInterface } from "@langchain/core/embeddings";
import type { TroubleshootingEntry } from "../types";

/**
 * Simple in-memory vector store for semantic search of troubleshooting entries
 * Uses embeddings for semantic similarity
 */
interface VectorDocument {
  entryId: string;
  text: string;
  embedding: number[];
}

export class TroubleshootingVectorStore {
  private documents: VectorDocument[] = [];
  private embeddings: EmbeddingsInterface;
  private entries: TroubleshootingEntry[] = [];
  private initialized: boolean = false;

  constructor() {
    // Try to use Deepseek for embeddings, but fall back to OpenAI if needed
    // Note: Deepseek may not support embeddings - if so, vector search will be disabled
    const apiKey = process.env.DEEPSEEK_API_KEY || process.env.OPENAI_API_KEY;
    const baseURL = process.env.DEEPSEEK_API_BASE ?? "https://api.deepseek.com/v1";
    
    // Check if we should use OpenAI embeddings instead (if OPENAI_API_KEY is set separately)
    const useOpenAI = !!process.env.OPENAI_API_KEY && !process.env.DEEPSEEK_API_KEY;
    
    const embeddingConfig: any = {
      openAIApiKey: apiKey,
      model: process.env.DEEPSEEK_EMBEDDING_MODEL || 
             process.env.OPENAI_EMBEDDING_MODEL || 
             "text-embedding-3-small",
    };

    // Only add configuration if not using OpenAI directly
    if (!useOpenAI && apiKey) {
      embeddingConfig.configuration = {
        baseURL: baseURL,
      };
    }

    this.embeddings = new OpenAIEmbeddings(embeddingConfig);
  }

  /**
   * Initialize the vector store with all troubleshooting entries
   * This should be called once on startup
   */
  async initialize(entries: TroubleshootingEntry[]): Promise<void> {
    if (this.initialized) {
      console.log("[TroubleshootingVectorStore] Already initialized, skipping");
      return;
    }

    console.log(`[TroubleshootingVectorStore] Initializing with ${entries.length} entries...`);
    this.entries = entries;

    try {
      // Create searchable text for each entry
      const texts = entries.map((entry) => this.buildSearchableText(entry));

      // Generate embeddings in batches (to avoid rate limits)
      const batchSize = 100;
      const allEmbeddings: number[][] = [];

      for (let i = 0; i < texts.length; i += batchSize) {
        const batch = texts.slice(i, i + batchSize);
        console.log(`[TroubleshootingVectorStore] Embedding batch ${Math.floor(i / batchSize) + 1}/${Math.ceil(texts.length / batchSize)}...`);
        const batchEmbeddings = await this.embeddings.embedDocuments(batch);
        allEmbeddings.push(...batchEmbeddings);
      }

      // Store documents with embeddings
      this.documents = entries.map((entry, index) => ({
        entryId: entry.id,
        text: texts[index]!,
        embedding: allEmbeddings[index]!,
      }));

      this.initialized = true;
      console.log("[TroubleshootingVectorStore] Initialization complete");
    } catch (error) {
      console.error("[TroubleshootingVectorStore] Failed to initialize:", error);
      // Continue without vector search if initialization fails
      this.documents = [];
    }
  }

  private buildSearchableText(entry: TroubleshootingEntry): string {
    const parts: string[] = [
      entry.symptom,
      entry.title,
      entry.content,
      `Appliance type: ${entry.appliance_type}`,
      entry.brand !== "ALL" ? `Brand: ${entry.brand}` : "",
      entry.referenced_components ? `Components: ${entry.referenced_components}` : "",
    ].filter(Boolean);

    return parts.join(". ");
  }

  /**
   * Calculate cosine similarity between two vectors
   */
  private cosineSimilarity(a: number[], b: number[]): number {
    if (a.length !== b.length) return 0;
    let dotProduct = 0;
    let normA = 0;
    let normB = 0;
    for (let i = 0; i < a.length; i++) {
      dotProduct += a[i]! * b[i]!;
      normA += a[i]! * a[i]!;
      normB += b[i]! * b[i]!;
    }
    return dotProduct / (Math.sqrt(normA) * Math.sqrt(normB));
  }

  /**
   * Search for troubleshooting entries using semantic similarity
   * Returns entries sorted by relevance score
   */
  async search(
    query: string,
    applianceType?: string,
    brand?: string,
    limit: number = 10
  ): Promise<Array<{ entry: TroubleshootingEntry; score: number }>> {
    if (!this.initialized || this.documents.length === 0) {
      console.warn("[TroubleshootingVectorStore] Not initialized, returning empty results");
      return [];
    }

    try {
      // Generate embedding for query
      const queryEmbedding = await this.embeddings.embedQuery(query);

      // Calculate similarity scores
      const results: Array<{ entry: TroubleshootingEntry; score: number }> = [];
      for (const doc of this.documents) {
        const entry = this.entries.find((e) => e.id === doc.entryId);
        if (!entry) continue;

        // Filter by appliance type if provided
        if (applianceType) {
          const normalizedApplianceType = applianceType.toLowerCase();
          const entryApplianceType = entry.appliance_type.toLowerCase();
          if (normalizedApplianceType !== entryApplianceType) {
            continue;
          }
        }

        // Filter by brand if provided
        if (brand) {
          const matchesBrand =
            entry.brand.toLowerCase() === brand.toLowerCase() || entry.brand === "ALL";
          if (!matchesBrand) {
            continue;
          }
        }

        const similarity = this.cosineSimilarity(queryEmbedding, doc.embedding);
        results.push({ entry, score: similarity });
      }

      // Sort by score (highest first) and return top results
      return results
        .sort((a, b) => b.score - a.score)
        .slice(0, limit);
    } catch (error) {
      console.error("[TroubleshootingVectorStore] Search failed:", error);
      return [];
    }
  }

  isInitialized(): boolean {
    return this.initialized && this.documents.length > 0;
  }
}

