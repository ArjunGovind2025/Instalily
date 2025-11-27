import type { AgentResponse, SessionState, ChatTurn } from "./types";
import { AgentGraph2 } from "./graph2";
import { PartRepository } from "./repositories/PartRepository";
import { ModelRepository } from "./repositories/ModelRepository";
import { CompatibilityRepository } from "./repositories/CompatibilityRepository";
import { TroubleshootingRepository } from "./repositories/TroubleshootingRepository";
import { PartVectorStore } from "./repositories/VectorStore";
import { TroubleshootingVectorStore } from "./repositories/TroubleshootingVectorStore";
import { BlogKBVectorStore } from "./repositories/BlogKBVectorStore";
import { BlogKBRepository } from "./repositories/BlogKBRepository";
import { createDeepseekClient } from "./tools/deepseekClient";

const partRepository = new PartRepository();
const modelRepository = new ModelRepository();
const compatibilityRepository = new CompatibilityRepository();
const troubleshootingRepository = new TroubleshootingRepository();
const blogKBRepository = new BlogKBRepository();
const llm = createDeepseekClient();

// Initialize vector stores for semantic search
const partVectorStore = new PartVectorStore();
const troubleshootingVectorStore = new TroubleshootingVectorStore();
const blogKBVectorStore = new BlogKBVectorStore();

// Initialize search capabilities (TF-IDF and vector search)
let searchInitialized = false;
async function initializeSearch() {
  if (searchInitialized) return;
  try {
    await partRepository.initializeSearch(partVectorStore);
    await troubleshootingRepository.initializeVectorSearch(troubleshootingVectorStore);
    await blogKBRepository.initializeVectorSearch(blogKBVectorStore);
    searchInitialized = true;
    console.log("[Agent] Search capabilities initialized successfully");
  } catch (error) {
    console.error("[Agent] Failed to initialize search capabilities:", error);
    // Continue without vector search - TF-IDF will still work
  }
}

// Initialize search on startup (non-blocking)
initializeSearch().catch((error) => {
  console.error("[Agent] Search initialization error:", error);
});

const graph = new AgentGraph2({
  llm,
  partRepository,
  modelRepository,
  compatibilityRepository,
  troubleshootingRepository,
});

const sessionStore = new Map<string, SessionState>();

const MAX_HISTORY_TURNS = 10;
const SUMMARY_TRIGGER_TURNS = 20;

async function summarizeHistory(
  history: ChatTurn[],
  previousSummary?: string
): Promise<string> {
  try {
    console.log("[Memory] Summarizing history", {
      previousSummary: previousSummary ?? "",
      turns: history.length,
    });

    const recent = history.slice(-MAX_HISTORY_TURNS);
    const transcript = recent
      .map((turn) => `${turn.role === "user" ? "User" : "Assistant"}: ${turn.message}`)
      .join("\n");

    const summaryPrompt = [
      {
        role: "system" as const,
        content:
          "You summarize short customer support chats for a PartSelect agent. " +
          "In 1-2 concise sentences, capture the main appliance type, brand, " +
          "any model or part numbers mentioned, and the core issue or goal. " +
          "Do not include greetings or filler.",
      },
      {
        role: "human" as const,
        content: `${previousSummary ? `Previous summary:\n${previousSummary}\n\n` : ""}Recent conversation:\n${transcript}`,
      },
    ];

    const result = await llm.invoke(summaryPrompt);
    console.log("[Memory] Summary LLM raw result:", result);

    const content = (result as any)?.content;
    if (typeof content === "string") {
      return content;
    }
    if (Array.isArray(content)) {
      return content.map((c) => (typeof c === "string" ? c : c?.text ?? "")).join(" ");
    }
    return String(content ?? "");
  } catch (error) {
    console.warn("[Memory] Failed to summarize history", error);
    return previousSummary ?? "";
  }
}

export async function handleChat(
  sessionId: string,
  message: string
): Promise<AgentResponse> {
  if (message.trim().toLowerCase() === "__reset__") {
    console.log(`[Session] clearing session ${sessionId} per reset trigger`);
    sessionStore.delete(sessionId);
    return {
      message: "Hi there! How can I help today?",
      updatedSessionState: { sessionId },
    };
  }

  const sessionState =
    sessionStore.get(sessionId) ?? ({ sessionId } as SessionState);

  const { response, intent } = await graph.run(message, sessionState);

  const previousHistory = sessionState.history ?? [];
  const newHistory: ChatTurn[] = [
    ...previousHistory,
    { role: "user", message },
    { role: "assistant", message: response.message },
  ];

  let summary: string | undefined = sessionState.summary;
  let trimmedHistory = newHistory;

  if (newHistory.length > SUMMARY_TRIGGER_TURNS) {
    summary = await summarizeHistory(newHistory, sessionState.summary);
    trimmedHistory = newHistory.slice(-MAX_HISTORY_TURNS);
  }

  const sessionUpdate = response.updatedSessionState || {};
  
  // If updatedSessionState is empty object, it means we want to clear pendingQuery
  const shouldClearPendingQuery =
    sessionState.pendingQuery &&
    Object.keys(sessionUpdate).length === 0;

  const updatedSession: SessionState = {
    ...sessionState,
    ...sessionUpdate,
    lastIntent: intent,
    history: trimmedHistory,
    ...(summary !== undefined ? { summary } : {}),
    // Keep lastSymptom from sessionUpdate if provided, otherwise keep existing
    ...(sessionUpdate.lastSymptom ? { lastSymptom: sessionUpdate.lastSymptom } : sessionState.lastSymptom ? { lastSymptom: sessionState.lastSymptom } : {}),
  };

  // Clear pendingQuery if needed (using delete to work around TypeScript exactOptionalPropertyTypes)
  if (shouldClearPendingQuery) {
    delete (updatedSession as any).pendingQuery;
  }
  sessionStore.set(sessionId, updatedSession);

  return {
    ...response,
    updatedSessionState: updatedSession,
  };
}

