import { OpenAIEmbeddings } from "@langchain/openai";
import type { EmbeddingsInterface } from "@langchain/core/embeddings";
import type { Part } from "../types";

/**
 * Simple in-memory vector store for semantic search of parts
 * Uses embeddings for semantic similarity
 */
interface VectorDocument {
  partId: string;
  text: string;
  embedding: number[];
}

export class PartVectorStore {
  private documents: VectorDocument[] = [];
  private embeddings: EmbeddingsInterface;
  private parts: Part[] = [];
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
   * Initialize the vector store with all parts
   * This should be called once on startup
   */
  async initialize(parts: Part[]): Promise<void> {
    if (this.initialized) {
      console.log("[VectorStore] Already initialized, skipping");
      return;
    }

    console.log(`[VectorStore] Initializing with ${parts.length} parts...`);
    this.parts = parts;

    try {
      // Create searchable text for each part
      const texts = parts.map((part) => this.buildSearchableText(part));

      // Generate embeddings in batches (to avoid rate limits)
      const batchSize = 100;
      const allEmbeddings: number[][] = [];

      for (let i = 0; i < texts.length; i += batchSize) {
        const batch = texts.slice(i, i + batchSize);
        console.log(`[VectorStore] Embedding batch ${Math.floor(i / batchSize) + 1}/${Math.ceil(texts.length / batchSize)}...`);
        const batchEmbeddings = await this.embeddings.embedDocuments(batch);
        allEmbeddings.push(...batchEmbeddings);
      }

      // Store documents with embeddings
      this.documents = parts.map((part, index) => ({
        partId: part.part_id,
        text: texts[index]!,
        embedding: allEmbeddings[index]!,
      }));

      this.initialized = true;
      console.log("[VectorStore] Initialization complete");
    } catch (error) {
      console.error("[VectorStore] Failed to initialize:", error);
      // Continue without vector search if initialization fails
      this.documents = [];
    }
  }

  private buildSearchableText(part: Part): string {
    const parts: string[] = [
      part.title,
      part.description,
      `Brand: ${part.brand}`,
      `Appliance type: ${part.appliance_type}`,
      part.symptoms.length > 0 ? `Symptoms: ${part.symptoms.join(", ")}` : "",
      part.install_difficulty ? `Install difficulty: ${part.install_difficulty}` : "",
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
   * Search for parts using semantic similarity
   * Returns parts sorted by relevance score
   */
  async search(query: string, limit: number = 10): Promise<Array<{ part: Part; score: number }>> {
    if (!this.initialized || this.documents.length === 0) {
      console.warn("[VectorStore] Not initialized, returning empty results");
      return [];
    }

    try {
      // Generate embedding for query
      const queryEmbedding = await this.embeddings.embedQuery(query);

      // Calculate similarity scores
      const results: Array<{ part: Part; score: number }> = [];
      for (const doc of this.documents) {
        const similarity = this.cosineSimilarity(queryEmbedding, doc.embedding);
        const part = this.parts.find((p) => p.part_id === doc.partId);
        if (part) {
          results.push({ part, score: similarity });
        }
      }

      // Sort by score (highest first) and return top results
      return results
        .sort((a, b) => b.score - a.score)
        .slice(0, limit);
    } catch (error) {
      console.error("[VectorStore] Search failed:", error);
      return [];
    }
  }

  isInitialized(): boolean {
    return this.initialized && this.documents.length > 0;
  }
}

