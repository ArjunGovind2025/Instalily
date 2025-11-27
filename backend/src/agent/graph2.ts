import type {
  AgentDependencies,
  AgentResponse,
  ChatTurn,
  IntentType,
  Part,
  SessionState,
  TroubleshootingEntry,
} from "./types";
import { classifyIntent } from "./intents";
import { searchParts, getPartById } from "./tools/partTools";
import { checkCompatibility } from "./tools/compatibilityTools";
import { searchTroubleshooting } from "./tools/troubleshootingTools";
import { getModelNumberHelp } from "./tools/modelNumberHelpTools";
import { searchModels } from "./tools/modelTools";
import { ChatPromptTemplate } from "@langchain/core/prompts";
import type { BaseChatModel } from "@langchain/core/language_models/chat_models";

/**
 * AgentGraph2 is a streamlined version of the original AgentGraph.
 * Routing is simplified to a single intent classification pass,
 * and we lean on the LLM for nuanced intent sub-types (e.g. install difficulty requests)
 * instead of maintaining large sets of hard-coded phrase heuristics.
 */
export class AgentGraph2 {
  constructor(private readonly deps: AgentDependencies) {}

  async run(message: string, session: SessionState): Promise<{
    response: AgentResponse;
    intent: IntentType;
  }> {
    const pendingCheck = await this.handlePendingQuery(message, session);
    if (pendingCheck) {
      return pendingCheck;
    }

    const compatibilityCheck = await this.handleDirectCompatibilityQuestion(message, session);
    if (compatibilityCheck) {
      return compatibilityCheck;
    }

    const directParts = await this.handleDirectPartsForModelRequest(message, session);
    if (directParts) {
      return directParts;
    }

    const standaloneModel = await this.handleStandaloneModelNumber(message, session);
    if (standaloneModel) {
      return standaloneModel;
    }

    const sessionContext: Record<string, unknown> = {};
    if (session.currentModelId) sessionContext.currentModelId = session.currentModelId;
    if (session.currentBrand) sessionContext.currentBrand = session.currentBrand;
    if (session.currentApplianceType) sessionContext.currentApplianceType = session.currentApplianceType;
    if (session.lastSymptom) sessionContext.lastSymptom = session.lastSymptom;
    if (session.history) sessionContext.history = session.history as ChatTurn[];

    const { intent, entities } = await classifyIntent(
      this.deps.llm,
      message,
      session.summary,
      sessionContext
    );

    const mergedEntities = this.mergeEntities(entities, session);

    const flowResult = await this.executeIntent(intent, message, mergedEntities, session);

    if (
      intent !== "COMPATIBILITY_CHECK" &&
      intent !== "MODEL_NUMBER_HELP" &&
      intent !== "OUT_OF_SCOPE"
    ) {
      const enrichedMessage = await this.enrichResponseWithLLM(
        message,
        flowResult.response.message,
        flowResult.response.uiHints
      );
      flowResult.response.message = enrichedMessage;
    }

    if (mergedEntities.symptom) {
      flowResult.response.updatedSessionState = {
        ...(flowResult.response.updatedSessionState ?? {}),
        lastSymptom: mergedEntities.symptom,
      };
    }

    if (
      intent !== "COMPATIBILITY_CHECK" &&
      intent !== "MODEL_NUMBER_HELP" &&
      intent !== "OUT_OF_SCOPE"
    ) {
      const evaluated = await this.lightweightEvaluate(message, flowResult.response.message);
      if (!evaluated) {
        flowResult.response.message =
          "This isn't something I can help with directly. For the best answer, please check the product page on PartSelect.com or contact customer support.";
      }
    }

    return {
      response: flowResult.response,
      intent: flowResult.intent,
    };
  }

  private async handlePendingQuery(message: string, session: SessionState) {
    if (!session.pendingQuery) return null;
    const looksLikeModel = /^[A-Z0-9-]+$/i.test(message.trim()) && message.trim().length >= 6;
    if (!looksLikeModel) return null;

    const modelId = message.trim();
    const model = this.deps.modelRepository.getById(modelId);

    const mergedEntities: Record<string, string | undefined> = {
      ...session.pendingQuery.entities,
      modelId: model?.model_id ?? modelId,
    };
    if (model?.brand ?? session.pendingQuery.entities.brand) {
      mergedEntities.brand = model?.brand ?? session.pendingQuery.entities.brand;
    }
    if (model?.appliance_type ?? session.pendingQuery.entities.applianceType) {
      mergedEntities.applianceType =
        model?.appliance_type ?? session.pendingQuery.entities.applianceType;
    }

    const result = await this.executeIntent(
      session.pendingQuery.intent,
      session.pendingQuery.originalMessage,
      mergedEntities,
      session
    );

    const stateUpdate: Partial<SessionState> = {
      ...(result.response.updatedSessionState ?? {}),
      currentModelId: model?.model_id ?? modelId,
    };
    if (model?.brand ?? session.pendingQuery.entities.brand) {
      stateUpdate.currentBrand = model?.brand ?? session.pendingQuery.entities.brand!;
    }
    if (model?.appliance_type ?? session.pendingQuery.entities.applianceType) {
      stateUpdate.currentApplianceType =
        model?.appliance_type ?? session.pendingQuery.entities.applianceType!;
    }
    result.response.updatedSessionState = stateUpdate;

    return result;
  }

  private async handleStandaloneModelNumber(message: string, session: SessionState) {
    const looksLikeModel = /^[A-Z0-9-]+$/i.test(message.trim()) && message.trim().length >= 6;
    if (!looksLikeModel || session.pendingQuery) return null;

    const modelId = message.trim();
    const model = this.deps.modelRepository.getById(modelId);
    if (!model) {
      return {
        response: {
          message: `Thanks for the model number ${modelId}. Let me know what part or issue you'd like help with.`,
          updatedSessionState: {
            currentModelId: modelId,
          },
        },
        intent: "GENERAL_PRODUCT_SEARCH" as IntentType,
      };
    }

    return {
      response: {
        message: `Got it — ${model.brand} ${model.appliance_type} model ${model.model_id}. How can I help with this appliance?`,
        updatedSessionState: {
          currentModelId: model.model_id,
          currentBrand: model.brand,
          currentApplianceType: model.appliance_type,
        },
      },
      intent: "GENERAL_PRODUCT_SEARCH" as IntentType,
    };
  }

  private mergeEntities(
    entities: Record<string, string | undefined>,
    session: SessionState
  ): Record<string, string | undefined> {
    return {
      ...entities,
      ...(session.currentModelId && !entities.modelId ? { modelId: session.currentModelId } : {}),
      ...(session.currentBrand && !entities.brand ? { brand: session.currentBrand } : {}),
      ...(session.currentApplianceType && !entities.applianceType
        ? { applianceType: session.currentApplianceType }
        : {}),
    };
  }

  private async executeIntent(
    intent: IntentType,
    message: string,
    entities: Record<string, string | undefined>,
    session: SessionState
  ): Promise<{ response: AgentResponse; intent: IntentType }> {
    switch (intent) {
      case "INSTALL_HELP":
        return {
          response: await this.installFlow(message, entities.partId),
          intent,
        };
      case "COMPATIBILITY_CHECK":
        return {
          response: await this.compatibilityFlow(entities.modelId, entities.partId),
          intent,
        };
      case "TROUBLESHOOTING":
        return {
          response: await this.troubleshootingFlow(
            entities.symptom ?? message,
            entities.brand,
            entities.applianceType
          ),
          intent,
        };
      case "GENERAL_PRODUCT_SEARCH":
        return {
          response: await this.generalProductSearchFlow(message, entities, session),
          intent,
        };
      case "MODEL_NUMBER_HELP":
        return {
          response: this.modelNumberHelpFlow(message),
          intent,
        };
      case "ORDER_SUPPORT":
        return {
          response: this.orderSupportFlow(),
          intent,
        };
      case "OUT_OF_SCOPE":
      default:
        return {
          response: this.outOfScopeFlow(),
          intent: "OUT_OF_SCOPE",
        };
    }
  }

  private async installFlow(message: string, partId?: string): Promise<AgentResponse> {
    const targetPartId = partId ?? undefined;
    const part =
      (targetPartId && (await getPartById(this.deps.partRepository, targetPartId))) ??
      (await searchParts(this.deps.partRepository, message))[0];

    if (!part) {
      return {
        message: "I couldn't find that part in the PartSelect catalog. Could you double-check the part number?",
      };
    }

    const emphasizeDifficulty = await this.detectDifficultyQuestion(message);

    const steps = [
      "Disconnect power and water before starting.",
      "Remove the old assembly by loosening mounting screws or tabs holding the part in place.",
      "Transfer any reusable brackets or harnesses from the old part to the new one.",
      "Install the new part, ensure wiring harnesses click into place, then restore power.",
      part.install_video_url
        ? `Watch the official install video for visuals: ${this.formatLink(
            part.install_video_url,
            "Install video"
          )}`
        : "Refer to the product detail page for install diagrams.",
    ];

    const lines: string[] = [];

    if (emphasizeDifficulty && (part.install_difficulty || part.install_time_minutes)) {
      const effortBits: string[] = [];
      if (part.install_difficulty) effortBits.push(`Difficulty: ${part.install_difficulty}`);
      if (part.install_time_minutes && Number.isFinite(part.install_time_minutes)) {
        effortBits.push(`Estimated time: ~${part.install_time_minutes} minutes`);
      }
      if (effortBits.length) {
        lines.push(`${part.title} (${part.part_id}) installation`);
        lines.push(effortBits.join(" • "));
        lines.push("");
        lines.push("Steps:");
      }
    } else {
      lines.push(`Here are the install basics for ${part.title} (${part.part_id}):`);
    }

    steps.forEach((step, idx) => lines.push(`${idx + 1}. ${step}`));

    return {
      message: lines.join("\n"),
      uiHints: { parts: [part] },
    };
  }

  private async compatibilityFlow(modelId?: string, partId?: string): Promise<AgentResponse> {
    const normalizedPartId = partId?.trim().toUpperCase();
    const normalizedModelId = modelId?.trim().toUpperCase();

    if (!normalizedPartId) {
      return {
        message:
          "To check compatibility I need both the appliance model number and the PartSelect part number. Share whichever is missing and I'll verify it for you.",
      };
    }

    if (!normalizedModelId || normalizedModelId === normalizedPartId) {
      const part = await getPartById(this.deps.partRepository, normalizedPartId);
      if (part) {
        return {
          message: [
            `Here's what I have on ${part.part_id}:`,
            `${part.title} • ${part.appliance_type} • ${part.brand}`,
            part.description,
            part.price ? `Price: $${part.price}` : "",
            part.product_url ? `Product page: ${this.formatLink(part.product_url, "View part")}` : "",
            "",
            "Share your appliance model number when you're ready for a compatibility check.",
          ]
            .filter(Boolean)
            .join("\n"),
          uiHints: { parts: [part] },
        };
      }

      return {
        message:
          "I have that part noted. Once you share the appliance model number I can confirm whether it fits.",
      };
    }

    const result = await checkCompatibility(
      this.deps.compatibilityRepository,
      this.deps.partRepository,
      this.deps.modelRepository,
      normalizedModelId,
      normalizedPartId
    );

    const partForUI: Part =
      result.part ||
      ({
        part_id: normalizedPartId,
        mpn_id: "",
        title: `Part ${normalizedPartId}`,
        description: `Replacement part ${normalizedPartId}`,
        appliance_type: result.model?.appliance_type ?? "Appliance",
        brand: result.model?.brand ?? "Unknown",
        price: 0,
        availability: "Unknown",
        symptoms: [],
        product_url: `https://www.partselect.com/${normalizedPartId}.htm`,
        install_video_url: "",
      } satisfies Part);

    if (result.isCompatible) {
      return {
        message: `${normalizedPartId} is confirmed to fit ${normalizedModelId}.`,
        uiHints: { parts: [partForUI] },
      };
    }

    const lines = [
      `${normalizedPartId} is not compatible with ${normalizedModelId}.`,
      "",
      "You can double-check compatibility:",
      "• Use the model search or 'Check compatibility' tool on PartSelect.com",
      "• Or contact customer support with both the model number and this part number",
    ];

    return {
      message: lines.join("\n"),
      uiHints: { parts: [partForUI] },
    };
  }

  private async troubleshootingFlow(
    symptomText: string,
    brand?: string,
    applianceType?: string
  ): Promise<AgentResponse> {
    const entries = await searchTroubleshooting(
      this.deps.troubleshootingRepository,
      symptomText,
      brand,
      applianceType
    );
    if (!entries.length) {
      return {
        message:
          "I couldn't find troubleshooting tips for that symptom yet. Could you share the appliance brand and more detail?",
      };
    }

    const entry =
      entries.length === 1
        ? entries[0]!
        : await this.selectBestTroubleshootingEntry(symptomText, entries, applianceType, brand);

    const likelyParts = entry.likely_part_ids.length
      ? this.deps.partRepository.listByIds(entry.likely_part_ids)
      : [];

    const lines: string[] = [];
    lines.push(entry.title || `Troubleshooting ${entry.symptom}`);
    lines.push("");

    if (entry.safety_notes) {
      lines.push(`⚠️ SAFETY FIRST: ${entry.safety_notes}`);
      lines.push("");
    }

    if (entry.content) {
      lines.push(entry.content);
      lines.push("");
    }

    if (entry.referenced_components) {
      lines.push("Common parts to inspect:");
      entry.referenced_components
        .split(",")
        .map((c) => c.trim())
        .filter(Boolean)
        .forEach((comp) => lines.push(`• ${comp}`));
      lines.push("");
    }

    if (entry.reference_url) {
      lines.push("Detailed guide:");
      lines.push(this.formatLink(entry.reference_url, "View guide"));
      lines.push("");
    }

    if (entry.repair_video_url) {
      lines.push("Repair video:");
      lines.push(this.formatLink(entry.repair_video_url, "Watch video"));
    }

    return {
      message: lines.join("\n"),
      ...(likelyParts.length ? { uiHints: { parts: likelyParts } } : {}),
    };
  }

  private async generalProductSearchFlow(
    message: string,
    entities: Record<string, string | undefined>,
    session: SessionState
  ): Promise<AgentResponse> {
    if (entities.partId) {
      const part = await getPartById(this.deps.partRepository, entities.partId);
      if (!part) {
        return {
          message: `I couldn't find a PartSelect entry for ${entities.partId}. Could you double-check the part number?`,
        };
      }
      return {
        message: [
          `Here's what I have on ${part.part_id}:`,
          `${part.title} • ${part.appliance_type} • ${part.brand}`,
          part.description,
          part.price ? `Price: $${part.price}` : "",
          part.install_difficulty ? `Install difficulty: ${part.install_difficulty}` : "",
          part.product_url ? `Product page: ${this.formatLink(part.product_url, "View part")}` : "",
        ]
          .filter(Boolean)
          .join("\n"),
        uiHints: { parts: [part] },
      };
    }

    const modelId = entities.modelId ?? session.currentModelId;
    let symptom = entities.symptom?.trim();
    let hasSymptom = !!symptom;
    const searchTerm = symptom?.length ? symptom : message;

    if (!modelId) {
      return {
        message:
          "I can help you find the right part. Could you share your appliance model number so I can narrow it down?",
        updatedSessionState: {
          pendingQuery: {
            originalMessage: message,
            entities,
            intent: "GENERAL_PRODUCT_SEARCH",
          },
        },
      };
    }

    const messageLower = message.toLowerCase();
    const partIdInMessage = this.extractPartId(message);
    const asksForPartsList = this.looksLikePartsListingQuestion(messageLower);
    const mentionsPartDirectly = partIdInMessage !== undefined || messageLower.includes("part");

    if (asksForPartsList && symptom && !partIdInMessage) {
      const normalizedSymptom = symptom.toLowerCase();
      const looksLikeRealSymptom = /(cool|cold|warm|hot|heat|freeze|ice|water|leak|noise|won't|doesn't|not|error|code|door|fan|motor|compressor)/.test(
        normalizedSymptom
      );
      if (!looksLikeRealSymptom || normalizedSymptom.includes("part")) {
        symptom = undefined;
        hasSymptom = false;
      }
    }
    if (!hasSymptom && !mentionsPartDirectly) {
      const model = this.deps.modelRepository.getById(modelId);
      const modelUrl = model
        ? `https://www.partselect.com/Models/${model.model_id}/`
        : undefined;
      const lines = [
        `Great, I have ${modelId} noted.`,
        "Let me know the symptom or component you're working on and I can suggest parts.",
      ];
      if (modelUrl) {
        lines.push(
          `In the meantime you can browse the model's product page: ${this.formatLink(
            modelUrl,
            modelId
          )}`
        );
      }
      return { message: lines.join("\n") };
    }

    const compatiblePartIds = this.deps.compatibilityRepository.getCompatiblePartIds(modelId);

    if (!hasSymptom && asksForPartsList && !partIdInMessage) {
      return this.buildCompatiblePartsResponse(modelId, compatiblePartIds);
    }

    const candidates = await searchParts(this.deps.partRepository, searchTerm);

    const filtered = compatiblePartIds.length
      ? candidates.filter((part) => compatiblePartIds.includes(part.part_id))
      : candidates;

    if (!filtered.length) {
      const model = this.deps.modelRepository.getById(modelId);
      const modelUrl =
        model?.model_id ? `https://www.partselect.com/Models/${model.model_id}/` : undefined;
      const lines = [
        `I couldn't find symptom-specific matches for ${modelId}.`,
        "Here are a couple of next steps:",
        "• Share more detail about the issue (symptom or component) and I can search again.",
      ];
      if (modelUrl) {
        lines.push(`• Browse the product page for this model: ${this.formatLink(modelUrl, modelId)}`);
      } else {
        lines.push("• Browse the model's product page on PartSelect.com");
      }
      return { message: lines.join("\n") };
    }

    const topParts = filtered.slice(0, 3);
    const lines: string[] = [
      `Parts that fit ${modelId}:`,
      "",
      ...topParts.map(
        (part) =>
          `${part.title} (${part.part_id}) • ${part.brand}\n${part.description}${
            part.product_url ? `\n${this.formatLink(part.product_url, "View part")}` : ""
          }`
      ),
    ];

    return {
      message: lines.join("\n"),
      uiHints: { parts: topParts },
    };
  }

  private async handleDirectPartsForModelRequest(
    message: string,
    session: SessionState
  ): Promise<{ response: AgentResponse; intent: IntentType } | null> {
    const lower = message.toLowerCase();
    const asksForPartsList = this.looksLikePartsListingQuestion(lower);
    const hasPartNumbers = this.extractPartId(message) !== undefined;
    if (!asksForPartsList || hasPartNumbers) {
      return null;
    }

    const modelId = this.extractModelId(message) ?? session.currentModelId;
    if (!modelId) {
      return null;
    }

    const response = this.buildCompatiblePartsResponse(modelId);
    return {
      response,
      intent: "GENERAL_PRODUCT_SEARCH",
    };
  }

  private async handleDirectCompatibilityQuestion(
    message: string,
    session: SessionState
  ): Promise<{ response: AgentResponse; intent: IntentType } | null> {
    const partId = this.extractPartId(message);
    if (!partId) {
      return null;
    }

    const modelId = this.extractModelId(message) ?? session.currentModelId;
    if (!modelId) {
      return null;
    }

    const response = await this.compatibilityFlow(modelId, partId);
    return {
      response,
      intent: "COMPATIBILITY_CHECK",
    };
  }

  private extractModelId(message: string): string | undefined {
    const candidates = message.match(/([A-Z0-9-]*\d[A-Z0-9-]{5,})/gi);
    if (!candidates) return undefined;

    for (const candidate of candidates) {
      const normalized = candidate.trim().toUpperCase();
      if (normalized.length < 6) continue;
      const model = this.deps.modelRepository.getById(normalized);
      if (model) {
        return model.model_id;
      }
    }

    return candidates[0]?.trim().toUpperCase();
  }

  private extractPartId(message: string): string | undefined {
    const match = message.match(/PS\d{5,}/i);
    return match ? match[0]!.toUpperCase() : undefined;
  }

  private looksLikePartsListingQuestion(lowerMessage: string): boolean {
    return (
      /\bwhat\s+parts\b/.test(lowerMessage) ||
      /\bparts\s+do\s+you\s+have\b/.test(lowerMessage) ||
      /\bparts\s+for\b/.test(lowerMessage) ||
      /\bshow\s+me\s+parts\b/.test(lowerMessage)
    );
  }

  private buildCompatiblePartsResponse(modelId: string, presetIds?: string[]): AgentResponse {
    const compatiblePartIds =
      presetIds ?? this.deps.compatibilityRepository.getCompatiblePartIds(modelId);

    if (!compatiblePartIds.length) {
      const modelUrl = `https://www.partselect.com/Models/${modelId}/`;
      return {
        message: [
          `I noted ${modelId} but don't have its compatible parts indexed yet.`,
          "Share the component or symptom and I can look it up manually, or browse the model page:",
          this.formatLink(modelUrl, modelId),
        ].join("\n"),
      };
    }

    const compatibleParts = this.deps.partRepository.listByIds(compatiblePartIds);
    if (!compatibleParts.length) {
      return {
        message: `I know ${modelId} but couldn't load detailed parts yet. Try sharing the specific component or symptom and I'll search again.`,
      };
    }

    const topParts = compatibleParts.slice(0, 5);
    const lines: string[] = [
      `Here are common parts that fit ${modelId}:`,
      "",
      ...topParts.map(
        (part) =>
          `${part.title} (${part.part_id}) • ${part.brand}\n${part.description}${
            part.product_url ? `\n${this.formatLink(part.product_url, "View part")}` : ""
          }`
      ),
    ];

    if (compatibleParts.length > topParts.length) {
      lines.push(
        "",
        `Need more? Browse the full list: ${this.formatLink(
          `https://www.partselect.com/Models/${modelId}/`,
          modelId
        )}`
      );
    }

    return {
      message: lines.join("\n"),
      uiHints: { parts: topParts },
    };
  }

  private modelNumberHelpFlow(message: string): AgentResponse {
    const applianceHints = ["refrigerator", "fridge", "dishwasher", "washer"];
    const matches = applianceHints
      .filter((hint) => message.toLowerCase().includes(hint))
      .join(" ");
    const links = getModelNumberHelp(matches || "refrigerator dishwasher washer");
    const text = links
      .map(
        (link) =>
          `• ${link.appliance_type}: [${link.url}](${link.url})`
      )
      .join("\n");
    return {
      message: ["Here are tips for finding your model number:", text].join("\n"),
    };
  }

  private orderSupportFlow(): AgentResponse {
    return {
      message:
        "I can help with PartSelect order basics. For billing or shipping updates, please provide your order number or visit the PartSelect order tracking page.",
    };
  }

  private outOfScopeFlow(): AgentResponse {
    return {
      message: "I'm here to help with PartSelect appliance parts, installs, and troubleshooting for refrigerators and dishwashers.",
    };
  }

  private async enrichResponseWithLLM(
    question: string,
    baseAnswer: string,
    uiHints?: { parts?: Part[] }
  ): Promise<string> {
    const partSummaries =
      uiHints?.parts
        ?.map(
          (part) =>
            `${part.title} (${part.part_id}) • ${part.appliance_type} • ${part.brand}${
              part.product_url ? ` • ${this.formatLink(part.product_url, "View part")}` : ""
            }`
        )
        .join("\n") ?? "";

    const prompt = ChatPromptTemplate.fromMessages([
      [
        "system",
        "You are a concise PartSelect assistant. Rewrite the assistant response clearly and helpfully using the provided details. Use clean markdown (headings with #, bullet lists, links) and bold important terms with **double asterisks**. Keep it short, factual, and customer-friendly.",
      ],
      [
        "human",
        `User question: "{question}"

Draft response:
{answer}

Relevant parts (if any):
{parts}

Return an improved response. Do not invent new facts.`,
      ],
    ]);

    try {
      const result = await this.deps.llm.invoke(
        await prompt.format({
          question,
          answer: baseAnswer,
          parts: partSummaries || "None",
        })
      );
      const content = (result as any)?.content;
      const text = Array.isArray(content)
        ? content.map((item: any) => (typeof item === "string" ? item : item?.text ?? "")).join(" ")
        : typeof content === "string"
        ? content
        : String(content ?? "");
      return text.trim() || baseAnswer;
    } catch {
      return baseAnswer;
    }
  }

  private async lightweightEvaluate(question: string, answer: string): Promise<boolean> {
    const prompt = ChatPromptTemplate.fromMessages([
      [
        "system",
        "Judge whether the assistant's response answers the user's question. Be lenient: respond YES if it's generally helpful, NO if it clearly misses the point.",
      ],
      [
        "human",
        `User question: "{question}"
Assistant response: "{answer}"

Reply with YES or NO only.`,
      ],
    ]);

    try {
      const result = await this.deps.llm.invoke(
        await prompt.format({
          question,
          answer,
        })
      );
      const content = (result as any)?.content;
      const text = Array.isArray(content)
        ? content.map((item: any) => (typeof item === "string" ? item : item?.text ?? "")).join(" ")
        : typeof content === "string"
        ? content
        : String(content ?? "");
      return text.trim().toUpperCase().startsWith("Y");
    } catch {
      return true;
    }
  }

  private async detectDifficultyQuestion(message: string): Promise<boolean> {
    const prompt = ChatPromptTemplate.fromMessages([
      [
        "system",
        "You analyze short customer questions about appliance part installation.",
      ],
      [
        "human",
        `Question: "{message}"
\nRespond with YES if the user is asking specifically about installation difficulty or effort level. Otherwise respond with NO.`,
      ],
    ]);

    const result = await this.deps.llm.invoke(
      await prompt.format({
        message,
      })
    );

    const content = (result as any)?.content;
    const text = Array.isArray(content)
      ? content.map((item: any) => (typeof item === "string" ? item : item?.text ?? "")).join(" ")
      : typeof content === "string"
      ? content
      : String(content ?? "");

    return text.trim().toUpperCase().startsWith("Y");
  }

  private async selectBestTroubleshootingEntry(
    userSymptom: string,
    candidates: TroubleshootingEntry[],
    applianceType?: string,
    brand?: string
  ): Promise<TroubleshootingEntry> {
    const candidateDescriptions = candidates
      .map(
        (entry, index) => `Candidate ${index + 1}:
- ID: ${entry.id}
- Symptom: ${entry.symptom}
- Title: ${entry.title}
- Appliance type: ${entry.appliance_type}
- Brand: ${entry.brand}
- Summary: ${entry.content.slice(0, 200)}${entry.content.length > 200 ? "..." : ""}`
      )
      .join("\n\n");

    const prompt = ChatPromptTemplate.fromMessages([
      [
        "system",
        "Select the troubleshooting entry that best matches the user's symptom. Respond with the candidate number only.",
      ],
      [
        "human",
        `User symptom: "{userSymptom}"
Appliance type: ${applianceType ?? "Unknown"}
Brand: ${brand ?? "Unknown"}

Candidates:
{candidates}

Which entry (1-${candidates.length}) best matches? Reply with the number only.`,
      ],
    ]);

    try {
      const result = await this.deps.llm.invoke(
        await prompt.format({
          userSymptom,
          candidates: candidateDescriptions,
        })
      );

      const content = (result as any)?.content;
      const text = Array.isArray(content)
        ? content.map((item: any) => (typeof item === "string" ? item : item?.text ?? "")).join(" ")
        : typeof content === "string"
        ? content
        : String(content ?? "");

      const match = text.trim().match(/\d+/);
      if (!match) return candidates[0]!;
      const index = Math.max(0, Math.min(parseInt(match[0]!, 10) - 1, candidates.length - 1));
      return candidates[index]!;
    } catch {
      return candidates[0]!;
    }
  }

  private formatLink(url?: string, label?: string): string {
    if (!url) return "";
    const trimmed = url.trim();
    if (!trimmed) return "";
    return `[${label ?? trimmed}](${trimmed})`;
  }
}

