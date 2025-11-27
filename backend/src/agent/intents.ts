import { z } from "zod";
import { ChatPromptTemplate } from "@langchain/core/prompts";
import { StructuredOutputParser } from "@langchain/core/output_parsers";
import type { BaseChatModel } from "@langchain/core/language_models/chat_models";
import type { IntentType } from "./types";

const intentParser = StructuredOutputParser.fromZodSchema(
  z.object({
    intent: z.enum([
      "INSTALL_HELP",
      "COMPATIBILITY_CHECK",
      "TROUBLESHOOTING",
      "GENERAL_PRODUCT_SEARCH",
      "MODEL_NUMBER_HELP",
      "ORDER_SUPPORT",
      "OUT_OF_SCOPE",
    ]),
    entities: z
      .object({
        partId: z.string().optional(),
        modelId: z.string().optional(),
        brand: z.string().optional(),
        applianceType: z.string().optional(),
        symptom: z.string().optional(),
      })
      .optional()
      .default({}),
  })
);

const intentPrompt = ChatPromptTemplate.fromMessages([
  [
    "system",
    "You classify intents for a PartSelect support agent. Only respond with valid JSON per instructions.",
  ],
  [
    "human",
    `You may be given context about the conversation or feedback about a previous classification attempt, then a new customer message.
Context (may be empty): "{context}"

CRITICAL PRIORITY RULE: Always extract entities from the CURRENT MESSAGE FIRST. Only use context when:
1. The current message contains pronouns like "it", "this", "that", "the problem" that need resolution
2. The current message is incomplete and explicitly needs information from context (e.g., "what about that model?")

If the current message explicitly mentions a model, brand, appliance type, symptom, or part - USE THAT, even if context has different values. The current message takes absolute precedence.

IMPORTANT: For pronoun resolution:
- If the message says "what parts can fix it" and context mentions "not getting cold enough", then "it" = "not getting cold enough"
- If the message says "is PS11752778 compatible with it?" and context has modelId, use that modelId
- BUT if the message says "is PS11752778 compatible with WDT780SAEM1?", use WDT780SAEM1 from the message, NOT from context

Classify ONLY the new customer message into one of the intents below.
- INSTALL_HELP: installing a specific part or how-to request (when a part number is mentioned).
- COMPATIBILITY_CHECK: asking if a part fits a model (when both part number and model number are mentioned).
- TROUBLESHOOTING: diagnosing symptoms or asking how to fix an issue when NO part number is mentioned (e.g., "my fridge is not cooling", "ice maker not working").
- GENERAL_PRODUCT_SEARCH: looking for parts to fix an issue (e.g., "do you have part to fix...", "I need a part for...") OR searching for parts/accessories. Use this when the user is asking for parts, even if they mention symptoms.
- MODEL_NUMBER_HELP: asking where to find the appliance model number on the machine.
- ORDER_SUPPORT: asking about orders, shipping, returns.
- OUT_OF_SCOPE: anything unrelated to refrigerator/dishwasher parts.

Key distinction:
- If user asks "do you have part to fix X" or "I need a part for X" or "what parts can fix X" → GENERAL_PRODUCT_SEARCH (even if X is a symptom or pronoun)
- If user just describes symptoms without asking for parts → TROUBLESHOOTING
- If user mentions a part number (PS...) → part-centric intent (GENERAL_PRODUCT_SEARCH / COMPATIBILITY_CHECK / INSTALL_HELP)

Extract entities with PRIORITY: CURRENT MESSAGE FIRST, then context only if needed:
- partId: PartSelect part numbers (e.g., PS11752778) - EXTRACT FROM MESSAGE FIRST
- modelId: Appliance model numbers (e.g., WDT780SAEM1, 10656839605) - EXTRACT FROM MESSAGE FIRST, use context ONLY if message has pronoun like "it" or "that model"
- brand: Appliance brands (e.g., Kenmore, Whirlpool, KitchenAid) - EXTRACT FROM MESSAGE FIRST, use context ONLY if not in message
- applianceType: Refrigerator, Dishwasher, Washer - EXTRACT FROM MESSAGE FIRST, use context ONLY if not in message
- symptom: Issues mentioned (e.g., "not getting cold", "leaking", "not making ice") - EXTRACT FROM MESSAGE FIRST, resolve pronouns from context ONLY if message has pronouns

Customer message: "{message}"`
  ],
  [
    "system",
    "Return a JSON object with fields: intent (one of the listed intents) and entities (object with optional partId, modelId, brand, applianceType, symptom string fields). Do not include any additional top-level fields.",
  ],
]);

export async function classifyIntent(
  llm: BaseChatModel,
  message: string,
  contextSummary?: string,
  sessionState?: {
    currentModelId?: string;
    currentBrand?: string;
    currentApplianceType?: string;
    lastSymptom?: string;
    history?: Array<{ role: string; message: string }>;
  }
): Promise<{ intent: IntentType; entities: Record<string, string | undefined> }> {
  try {
    // Check if message needs context (has pronouns or is incomplete)
    const messageLower = message.toLowerCase();
    const hasPronouns = /\b(it|this|that|those|these|the problem|the issue|the appliance|the model)\b/i.test(message);
    const isIncomplete = message.trim().length < 10 || /^(what about|how about|and|also|too)\b/i.test(message.trim());
    
    // Only build context if needed (pronouns or incomplete message)
    const needsContext = hasPronouns || isIncomplete;
    
    const contextParts: string[] = [];
    
    if (needsContext) {
      // Only provide context when message needs it
      if (contextSummary) {
        contextParts.push(`Conversation summary: ${contextSummary}`);
      }
      
      if (sessionState) {
        // Only include context that might help resolve pronouns or incomplete queries
        if (hasPronouns) {
          // For pronouns, provide relevant context
          if (sessionState.currentModelId) {
            contextParts.push(`Current model: ${sessionState.currentModelId}`);
          }
          if (sessionState.currentBrand) {
            contextParts.push(`Current brand: ${sessionState.currentBrand}`);
          }
          if (sessionState.currentApplianceType) {
            contextParts.push(`Current appliance type: ${sessionState.currentApplianceType}`);
          }
          if (sessionState.lastSymptom) {
            contextParts.push(`Last mentioned symptom/issue: ${sessionState.lastSymptom}`);
          }
        }
        
        // Include recent conversation history only for pronoun resolution
        if (hasPronouns && sessionState.history && sessionState.history.length > 0) {
          const recentHistory = sessionState.history.slice(-4); // Last 2 user-assistant pairs
          const historyText = recentHistory
            .map(turn => `${turn.role === "user" ? "User" : "Assistant"}: ${turn.message}`)
            .join("\n");
          contextParts.push(`Recent conversation:\n${historyText}`);
        }
      }
    }
    
    const fullContext = contextParts.length > 0 ? contextParts.join("\n") : "No previous context - extract all entities from the current message only.";

    console.log("[IntentClassifier] Invoking LLM with:", {
      message,
      contextLength: fullContext.length,
      hasSessionState: !!sessionState,
      needsContext,
      hasPronouns,
    });

    const result = await intentPrompt.pipe(llm).pipe(intentParser).invoke({
      message,
      context: fullContext,
    });

    console.log("[IntentClassifier] Parsed result:", result);

    return result as {
      intent: IntentType;
      entities: Record<string, string | undefined>;
    };
  } catch (error) {
    console.warn("[IntentClassifier] Failed to parse intent, defaulting to OUT_OF_SCOPE", error);
    return { intent: "OUT_OF_SCOPE", entities: {} };
  }
}

