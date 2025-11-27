import type { Part } from "../types";

/**
 * TF-IDF (Term Frequency-Inverse Document Frequency) search implementation
 * Prioritizes exact matches and term frequency over semantic similarity
 */
export class TFIDFSearch {
  private documents: Array<{ part: Part; text: string; terms: string[] }> = [];
  private termFrequencies: Map<string, Map<string, number>> = new Map(); // term -> partId -> frequency
  private documentFrequencies: Map<string, number> = new Map(); // term -> number of docs containing it
  private totalDocuments: number = 0;

  constructor(parts: Part[]) {
    this.totalDocuments = parts.length;
    this.buildIndex(parts);
  }

  private buildIndex(parts: Part[]): void {
    // Build searchable text for each part
    this.documents = parts.map((part) => {
      const text = this.buildSearchableText(part);
      const terms = this.tokenize(text);
      return { part, text, terms };
    });

    // Calculate term frequencies
    this.documents.forEach((doc) => {
      const termCounts = new Map<string, number>();
      doc.terms.forEach((term) => {
        termCounts.set(term, (termCounts.get(term) || 0) + 1);
      });

      termCounts.forEach((count, term) => {
        if (!this.termFrequencies.has(term)) {
          this.termFrequencies.set(term, new Map());
        }
        this.termFrequencies.get(term)!.set(doc.part.part_id, count / doc.terms.length);
      });
    });

    // Calculate document frequencies
    this.termFrequencies.forEach((partMap, term) => {
      this.documentFrequencies.set(term, partMap.size);
    });
  }

  private buildSearchableText(part: Part): string {
    const parts: string[] = [
      part.part_id,
      part.title,
      part.description,
      part.brand,
      part.appliance_type,
      ...(part.symptoms || []),
    ];
    return parts.join(" ").toLowerCase();
  }

  private tokenize(text: string): string[] {
    // Remove stop words and extract meaningful terms
    const stopWords = new Set([
      "the", "a", "an", "and", "or", "but", "in", "on", "at", "to", "for",
      "of", "with", "by", "from", "as", "is", "was", "are", "were", "be",
      "been", "being", "have", "has", "had", "do", "does", "did", "will",
      "would", "should", "could", "may", "might", "must", "can", "this",
      "that", "these", "those", "i", "you", "he", "she", "it", "we", "they",
      "me", "him", "her", "us", "them", "my", "your", "his", "her", "its",
      "our", "their", "suitable", "for", "appliances", "replaces", "common",
      "symptoms", "partselect"
    ]);

    return text
      .toLowerCase()
      .replace(/[^\w\s]/g, " ") // Replace punctuation with spaces
      .split(/\s+/)
      .filter((term) => term.length > 2 && !stopWords.has(term));
  }

  private calculateTFIDF(term: string, partId: string): number {
    const tf = this.termFrequencies.get(term)?.get(partId) || 0;
    const df = this.documentFrequencies.get(term) || 0;
    const idf = df > 0 ? Math.log(this.totalDocuments / df) : 0;
    return tf * idf;
  }

  search(query: string, limit: number = 10): Array<{ part: Part; score: number }> {
    const queryTerms = this.tokenize(query);
    if (queryTerms.length === 0) return [];

    const scores = new Map<string, number>();

    // Calculate TF-IDF scores for each document
    this.documents.forEach((doc) => {
      let score = 0;
      queryTerms.forEach((term) => {
        score += this.calculateTFIDF(term, doc.part.part_id);
      });

      // Boost exact phrase matches
      const queryLower = query.toLowerCase();
      if (doc.text.includes(queryLower)) {
        score += 10; // Significant boost for exact phrase
      }

      // Boost if part ID is in query
      if (queryLower.includes(doc.part.part_id.toLowerCase())) {
        score += 20; // Highest boost for part ID match
      }

      // Boost if title is contained in query
      if (queryLower.includes(doc.part.title.toLowerCase())) {
        score += 15; // High boost for title match
      }

      scores.set(doc.part.part_id, score);
    });

    // Sort by score and return top results
    return Array.from(scores.entries())
      .map(([partId, score]) => ({
        part: this.documents.find((d) => d.part.part_id === partId)!.part,
        score,
      }))
      .filter((result) => result.score > 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, limit);
  }
}

