import type { BaseChatModel } from "@langchain/core/language_models/chat_models";
import type { PartRepository } from "./repositories/PartRepository";
import type { ModelRepository } from "./repositories/ModelRepository";
import type { CompatibilityRepository } from "./repositories/CompatibilityRepository";
import type { TroubleshootingRepository } from "./repositories/TroubleshootingRepository";

export type IntentType =
  | "INSTALL_HELP"
  | "COMPATIBILITY_CHECK"
  | "TROUBLESHOOTING"
  | "GENERAL_PRODUCT_SEARCH"
  | "MODEL_NUMBER_HELP"
  | "ORDER_SUPPORT"
  | "OUT_OF_SCOPE";

export interface ChatTurn {
  role: "user" | "assistant";
  message: string;
}

export interface Part {
  part_id: string;
  mpn_id: string;
  title: string;
  description: string;
  appliance_type: string;
  brand: string;
  price: number;
  availability: string;
  install_difficulty?: string | undefined;
  install_time_minutes?: number | null | undefined;
  symptoms: string[];
  product_url: string;
  install_video_url: string;
}

export interface Model {
  model_id: string;
  appliance_type: string;
  brand: string;
  model_name: string;
  category: string;
}

export interface CompatibilityRecord {
  model_id: string;
  part_id: string;
}

export interface CompatibilityResult {
  part: Part | null;
  model: Model | null;
  isCompatible: boolean;
}

export interface InstallGuide {
  part: Part;
  steps: string[];
}

export interface TroubleshootingEntry {
  id: string;
  appliance_type: string;
  brand: string;
  symptom: string;
  title: string;
  content: string;
  likely_part_ids: string[];
  severity?: string;
  safety_notes?: string;
  referenced_components?: string;
  reference_url?: string;
  repair_video_url?: string;
}

export interface BlogKBEntry {
  id: string;
  appliance_type: string;
  brand: string;
  topic: string;
  title: string;
  body: string;
  related_symptoms: string[];
  related_part_ids: string[];
  url: string;
}

export interface SessionState {
  sessionId: string;
  lastIntent?: IntentType;
  cartPartIds?: string[];
  context?: Record<string, unknown>;
  history?: ChatTurn[];
  summary?: string;
  pendingQuery?: {
    originalMessage: string;
    entities: Record<string, string | undefined>;
    intent: IntentType;
  };
  currentModelId?: string;
  currentBrand?: string;
  currentApplianceType?: string;
  lastSymptom?: string; // Store last symptom mentioned for pronoun resolution
}

export interface AgentResponse {
  message: string;
  uiHints?: {
    parts?: Part[];
  };
  updatedSessionState?: Partial<SessionState>;
}

export interface ToolContext {
  partRepository: PartRepository;
  modelRepository: ModelRepository;
  compatibilityRepository: CompatibilityRepository;
  troubleshootingRepository: TroubleshootingRepository;
}

export interface AgentDependencies extends ToolContext {
  llm: BaseChatModel;
}

export interface Task {
  intent: IntentType;
  priority: number; // Lower = higher priority
  entities: Record<string, string | undefined>;
  context?: Record<string, unknown>; // Context from previous tasks
}

export interface TaskContext {
  userMessage: string;
  extractedEntities: {
    brand?: string;
    modelId?: string;
    partId?: string;
    applianceType?: string;
    symptom?: string;
  };
  previousResults?: {
    parts?: Part[];
    models?: Model[];
    troubleshooting?: TroubleshootingEntry[];
  };
}

