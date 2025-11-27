import { ChatOpenAI } from "@langchain/openai";

export function createDeepseekClient() {
  const apiKey = process.env.DEEPSEEK_API_KEY || process.env.OPENAI_API_KEY;
  if (!apiKey) {
    console.warn("[Deepseek] Missing DEEPSEEK_API_KEY. Responses will fail until configured.");
  }

  return new ChatOpenAI({
    apiKey,
    configuration: {
      baseURL: process.env.DEEPSEEK_API_BASE ?? "https://api.deepseek.com/v1",
    },
    model: process.env.DEEPSEEK_MODEL ?? "deepseek-chat",
    temperature: 0.1,
  });
}

