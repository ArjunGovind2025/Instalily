## PartSelect Agent Backend Architecture

This document explains how the Node + TypeScript backend works end‑to‑end, from receiving a chat message to routing it through the LangChain agent and returning a structured response to the client.

---

## 1. High‑Level Flow

**Request path:**

1. Frontend calls **`POST /api/chat`** with `{ sessionId, message }`.
2. Express server (`src/server.ts`) validates input and delegates to **`handleChat(sessionId, message)`**.
3. `handleChat` (`src/agent/index.ts`) loads the session, calls the **`AgentGraph`**, and updates session state.
4. `AgentGraph` (`src/agent/graph2.ts`):
   - Uses **Deepseek** (via LangChain) to classify **intent** and extract **entities** (part/model/brand).
   - Routes to a specific flow: INSTALL, COMPATIBILITY, TROUBLESHOOTING, SEARCH, ORDER, OUT_OF_SCOPE.
   - Each flow reads from **CSV‑backed repositories** (under `src/agent/data3/`) via small **tools**.
   - Returns an `AgentResponse` with:
     - `message`: the answer text.
     - `uiHints.parts`: parts to render as product cards.
5. `handleChat` wraps the response with `updatedSessionState` and sends JSON back to the frontend.

---

## 2. HTTP Layer: `src/server.ts`

The HTTP server is intentionally thin and only responsible for:

- Creating the Express app, applying `cors()` and `express.json()`.
- Exposing:
  - `GET /healthz` → health check.
  - `POST /api/chat` → main agent endpoint.

Key handler:

```ts
app.post("/api/chat", async (req, res) => {
  const { sessionId, message } = req.body ?? {};
  if (!sessionId || !message) {
    return res.status(400).json({ error: "sessionId and message are required" });
  }

  try {
    const response = await handleChat(sessionId, message);
    return res.json(response);
  } catch (error) {
    console.error("[/api/chat] Error", error);
    return res.status(500).json({ error: "Agent failed to respond. Please retry." });
  }
});
```

The actual AI/agent logic is fully encapsulated behind `handleChat`.

---

## 3. Agent Entry Point: `src/agent/index.ts`

This module wires together:

- **Repositories** (CSV‑backed data access):
  - `PartRepository`
  - `ModelRepository`
  - `CompatibilityRepository`
  - `TroubleshootingRepository`
- **LLM client**: Deepseek via LangChain (`createDeepseekClient()`).
- **AgentGraph**: orchestrator for all flows.
- **Session store**: `Map<string, SessionState>` in memory.

### 3.1. Global Singletons

At module load:

```ts
const partRepository = new PartRepository();
const modelRepository = new ModelRepository();
const compatibilityRepository = new CompatibilityRepository();
const troubleshootingRepository = new TroubleshootingRepository();
const llm = createDeepseekClient();

const graph = new AgentGraph({
  llm,
  partRepository,
  modelRepository,
  compatibilityRepository,
  troubleshootingRepository,
});

const sessionStore = new Map<string, SessionState>();
```

### 3.2. `handleChat(sessionId, message)`

This function is called from `server.ts`:

```ts
export async function handleChat(
  sessionId: string,
  message: string
): Promise<AgentResponse> {
  const sessionState =
    sessionStore.get(sessionId) ?? ({ sessionId } as SessionState);

  const { response, intent } = await graph.run(message, sessionState);

  const updatedSession = { ...sessionState, lastIntent: intent };
  sessionStore.set(sessionId, updatedSession);

  return {
    ...response,
    updatedSessionState: updatedSession,
  };
}
```

- Loads existing session or creates a new one.
- Calls `graph.run()` to process the message.
- Stores the new `lastIntent` and returns both the assistant message and the updated session.

---

## 4. Types & Domain Model: `src/agent/types.ts`

### 4.1. Intents

```ts
export type IntentType =
  | "INSTALL_HELP"
  | "COMPATIBILITY_CHECK"
  | "TROUBLESHOOTING"
  | "GENERAL_PRODUCT_SEARCH"
  | "ORDER_SUPPORT"
  | "OUT_OF_SCOPE";
```

### 4.2. Core Entities

- **Part**

  ```ts
  export interface Part {
    part_id: string;        // e.g., PS11752778
    mpn_id: string;         // manufacturer number
    title: string;
    description: string;
    appliance_type: string; // Refrigerator, Dishwasher, Washer, etc.
    brand: string;
    price: number;
    availability: string;
    symptoms: string[];     // parsed from CSV
    product_url: string;
    install_video_url: string;
  }
  ```

- **Model**

  ```ts
  export interface Model {
    model_id: string;       // e.g., WDT780SAEM1
    appliance_type: string;
    brand: string;
    model_name: string;
    category: string;
  }
  ```

- **Compatibility**

  ```ts
  export interface CompatibilityRecord {
    model_id: string;
    part_id: string;
  }

  export interface CompatibilityResult {
    part: Part | null;
    model: Model | null;
    isCompatible: boolean;
  }
  ```

- **TroubleshootingEntry**

  ```ts
  export interface TroubleshootingEntry {
    id: string;
    appliance_type: string;
    brand: string;
    symptom: string;
    content: string;
    likely_part_ids: string[];
  }
  ```

- **Session & Response**

  ```ts
  export interface SessionState {
    sessionId: string;
    lastIntent?: IntentType;
    cartPartIds?: string[];
    context?: Record<string, unknown>;
  }

  export interface AgentResponse {
    message: string;
    uiHints?: { parts?: Part[] };
    updatedSessionState?: SessionState;
  }
  ```

---

## 5. Data Sources & Repositories (`data3/` + `repositories/*.ts`)

### 5.1. Canonical CSVs: `src/agent/data3/`

These are the normalized CSVs used at runtime:

- `parts.csv` – one row per part (part ID, manufacturer ID, title, description, price, availability, symptoms, URLs, etc.).
- `models.csv` – one row per appliance model (id, type, brand, URL, part lists, videos).
- `compatibility.csv` – join table connecting `model_id` ↔ `part_id` (plus `source`, `note`).
- `troubleshooting.csv` – symptom knowledge base (appliance type, brand, symptom text, recommended parts).
- `blog_kb.csv` – blog content chunks for extended knowledge (not yet wired into the core flows).

### 5.2. CSV Loader: `csvLoader.ts`

All repositories use a shared loader:

```ts
export function loadCsvRecords<T>(relativePath: string): T[] {
  const absPath = path.resolve(__dirname, "..", "data3", relativePath);
  const content = fs.readFileSync(absPath, "utf-8");
  return parse(content, {
    columns: true,
    skip_empty_lines: true,
    bom: true,
    trim: true,
  }) as T[];
}
```

This loads the CSV file once at startup into memory as `T[]`.

### 5.3. PartRepository

Responsible for all part lookups.

- Loads raw rows from `parts.csv`.
- Normalizes `price` and `symptoms[]`.
- Exposes:
  - `getById(partId: string): Part | undefined`
  - `listByIds(partIds: string[]): Part[]`
  - `searchBySymptom(symptom: string, brand?: string): Part[]`
  - `searchByKeyword(term: string): Part[]`
  - `getAll(): Part[]`

### 5.4. ModelRepository

- Loads `Model` from `models.csv`.
- Exposes:
  - `getById(modelId: string): Model | undefined`
  - `searchByKeyword(term: string): Model[]`
  - `getAll(): Model[]`

### 5.5. CompatibilityRepository

- Loads rows from `compatibility.csv` and builds:

  ```ts
  Map<string, Set<string>> // model_id -> set of part_ids
  ```

- Exposes:

  ```ts
  isCompatible(modelId: string, partId: string): boolean
  buildResult(model: Model | undefined, part: Part | undefined): CompatibilityResult
  ```

### 5.6. TroubleshootingRepository

- Loads entries from `troubleshooting.csv`, splitting `likely_part_ids` into an array.
- Exposes:
  - `searchBySymptom(symptom: string, brand?: string): TroubleshootingEntry[]`
  - `getAll(): TroubleshootingEntry[]`

---

## 6. Non‑LLM Tools: `tools/*.ts`

These are small, pure‑TS helpers that sit on top of repositories. They make the agent graph code easier to read.

- `partTools.ts`
  - `searchParts(partRepo, query): Promise<Part[]>`
  - `getPartById(partRepo, partId): Promise<Part | undefined>`

- `modelTools.ts`
  - `getModelById(modelRepo, modelId)`
  - `searchModels(modelRepo, query)`

- `compatibilityTools.ts`
  - `checkCompatibility(compatRepo, partRepo, modelRepo, modelId, partId): Promise<CompatibilityResult>`

- `troubleshootingTools.ts`
  - `searchTroubleshooting(troubleshootingRepo, symptom, brand?)`

These tools are what the flows in `AgentGraph` call.

---

## 7. Deepseek LLM Integration & Intent Classification

### 7.1. Deepseek Client: `tools/deepseekClient.ts`

Configured via environment variables:

- `DEEPSEEK_API_KEY` (or `OPENAI_API_KEY` as fallback)
- `DEEPSEEK_API_BASE` (default: `https://api.deepseek.com/v1`)
- `DEEPSEEK_MODEL` (default: `deepseek-chat`)

```ts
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
```

### 7.2. Intent & Entity Extraction: `intents.ts`

This layer uses LangChain to:

1. Map free‑form text → one of the `IntentType` values.
2. Extract `partId`, `modelId`, and `brand` when present.

#### Zod Schema

```ts
const intentParser = StructuredOutputParser.fromZodSchema(
  z.object({
    intent: z.enum([
      "INSTALL_HELP",
      "COMPATIBILITY_CHECK",
      "TROUBLESHOOTING",
      "GENERAL_PRODUCT_SEARCH",
      "ORDER_SUPPORT",
      "OUT_OF_SCOPE",
    ]),
    entities: z.object({
      partId: z.string().optional(),
      modelId: z.string().optional(),
      brand: z.string().optional(),
    }).optional().default({}),
  })
);
```

#### Prompt Template

The prompt:

- Describes each intent in natural language.
- Asks the LLM to extract part/model numbers if they appear (e.g., “PS11752778”, “WDT780SAEM1”).
- Instructs the model to return **only JSON** matching the schema.

#### `classifyIntent(llm, message)`

```ts
export async function classifyIntent(
  llm: BaseChatModel,
  message: string
) {
  try {
    const result = await intentPrompt
      .pipe(llm)
      .pipe(intentParser)
      .invoke({ message });
    return result as { intent: IntentType; entities: Record<string, string | undefined> };
  } catch (error) {
    console.warn("[IntentClassifier] Failed to parse intent, defaulting to OUT_OF_SCOPE", error);
    return { intent: "OUT_OF_SCOPE", entities: {} };
  }
}
```

This is the **first step** of every message in `AgentGraph.run()`.

---

## 8. Agent Graph & Flows: `src/agent/graph2.ts`

This is the heart of the agent. It coordinates:

- Intent classification (LLM).
- Tool calls (repositories).
- Business logic for each intent.

### 8.1. `AgentGraph.run(message, sessionState)`

```ts
async run(message: string, session: SessionState) {
  const { intent, entities } = await classifyIntent(this.deps.llm, message);

  switch (intent) {
    case "INSTALL_HELP":
      return { response: await this.installFlow(message, entities.partId), intent };
    case "COMPATIBILITY_CHECK":
      return { response: await this.compatibilityFlow(entities.modelId, entities.partId), intent };
    case "TROUBLESHOOTING":
      return { response: await this.troubleshootingFlow(message, entities.brand), intent };
    case "GENERAL_PRODUCT_SEARCH":
      return { response: await this.generalSearchFlow(message), intent };
    case "ORDER_SUPPORT":
      return {
        response: { message: "I can help you with PartSelect order basics..." },
        intent,
      };
    case "OUT_OF_SCOPE":
    default:
      return {
        response: {
          message:
            "I'm focused on refrigerator and dishwasher parts support. "
            + "Could you share a part number, model number, or appliance symptom so I can help?",
        },
        intent: "OUT_OF_SCOPE",
      };
  }
}
```

Each branch calls a private flow method.

### 8.2. INSTALL_HELP Flow

**Goal:** Provide installation basics for a specific part.

Steps:

1. Determine target part ID:
   - Prefer `entities.partId`.
   - Fallback: regex `PS\d+` in the message (`extractPartIdFromText()`).
   - If not found, call `searchParts(partRepository, message)` and use the top result.
2. Fetch `Part` via `getPartById()` or `searchParts()`.
3. If no part → ask user to verify part number.
4. If found → build a step‑by‑step install guide string plus an install video link (if any).
5. Return `AgentResponse` with:
   - `message`: install steps.
   - `uiHints.parts = [part]` for UI rendering.

### 8.3. COMPATIBILITY_CHECK Flow

**Goal:** Answer “Does part X fit model Y?” questions.

Steps:

1. Ensure both `modelId` and `partId` are present; otherwise ask user to provide missing info.
2. Call `checkCompatibility(...)`:

   ```ts
   const result = await checkCompatibility(
     this.deps.compatibilityRepository,
     this.deps.partRepository,
     this.deps.modelRepository,
     modelId,
     partId
   );
   ```

3. If either entity is missing in the data → ask user to double‑check model/part numbers.
4. If both exist:
   - If `isCompatible` is true → reply with a **confirmed fit** message.
   - Else → say it’s not listed as compatible and suggest searching for alternatives.
5. Always include `uiHints.parts = [result.part]` if the part is found, so the UI can still show the part card.

### 8.4. TROUBLESHOOTING Flow

**Goal:** Diagnose and suggest steps based on symptoms.

Examples:

- “The ice maker on my Whirlpool fridge is not working.”
- “My dishwasher is leaking from the bottom.”

Steps:

1. Search `TroubleshootingRepository` via `searchTroubleshooting(repo, symptomText, brand?)`.
2. If no entries → ask for more details (brand, more description).
3. Take the first matching entry:
   - Build a guide:

     ```ts
     `Try these steps for ${entry.symptom} on a ${entry.brand} `
     + `${entry.appliance_type.toLowerCase()}:\n${entry.content}`
     ```

   - Map `entry.likely_part_ids` to full `Part` objects:

     ```ts
     const likelyParts = this.deps.partRepository.listByIds(entry.likely_part_ids);
     ```

4. Return `AgentResponse` with:
   - `message`: troubleshooting content.
   - `uiHints.parts`: likely replacement parts, if any.

### 8.5. GENERAL_PRODUCT_SEARCH Flow

**Goal:** Generic part lookup (search by keywords).

Steps:

1. Call `searchParts(partRepository, query)`.
2. If no results → ask for more information.
3. Otherwise, return:

   ```ts
   {
     message: `Here are the closest matches for "${query}":`,
     uiHints: { parts },
   }
   ```

The frontend displays a short text header plus multiple product cards.

### 8.6. ORDER_SUPPORT & OUT_OF_SCOPE

- ORDER_SUPPORT:
  - Currently returns a simple message that covers the basics and points users to order tracking.
  - No tool calls yet, but can later be extended with order APIs.

- OUT_OF_SCOPE:
  - Used as a safe fallback.
  - Instructs user that the agent only handles refrigerator/dishwasher parts + support, and asks for a part number, model number, or symptom.

---

## 9. End‑to‑End Example

### Example: “Is PS11752778 compatible with my WDT780SAEM1 model?”

1. Frontend sends:

   ```json
   {
     "sessionId": "abc123",
     "message": "Is PS11752778 compatible with my WDT780SAEM1 model?"
   }
   ```

2. `server.ts` forwards this to `handleChat("abc123", "...")`.
3. `handleChat`:
   - Loads `SessionState` for `abc123`.
   - Calls `graph.run(message, sessionState)`.
4. `AgentGraph.run`:
   - Calls `classifyIntent` via Deepseek → returns:

     ```json
     {
       "intent": "COMPATIBILITY_CHECK",
       "entities": {
         "partId": "PS11752778",
         "modelId": "WDT780SAEM1"
       }
     }
     ```

   - Routes to `compatibilityFlow("WDT780SAEM1", "PS11752778")`.
5. `compatibilityFlow`:
   - Calls `checkCompatibility(...)`:
     - Loads part & model from `PartRepository` / `ModelRepository`.
     - Looks up `(modelId, partId)` in `CompatibilityRepository`’s map (built from `data3/compatibility.csv`).
   - Builds message:
     - If found: “PS11752778 is confirmed to fit WDT780SAEM1.”
     - Else: “PS11752778 is not listed as compatible with WDT780SAEM1…”
   - Returns an `AgentResponse` with `uiHints.parts = [part]`.
6. `handleChat`:
   - Updates `lastIntent` to `COMPATIBILITY_CHECK` in `sessionStore`.
   - Returns JSON to the client.
7. Frontend:
   - Renders the message text as assistant speech.
   - Shows a product card for the part under the message (using `uiHints.parts`).

---

## 10. How to Extend or Modify

- **Add a new intent**:
  1. Add to `IntentType` in `types.ts`.
  2. Extend the Zod enum in `intents.ts` and update the prompt text.
  3. Add a new case in `AgentGraph.run()` and implement a new flow method.

- **Add a new tool / data source**:
  1. Create a new repository (e.g., `OrderRepository`) reading from CSV or a database.
  2. Add a thin `tools/*.ts` wrapper.
  3. Inject it into `AgentDependencies` in `types.ts` and into the `AgentGraph` constructor.
  4. Call it from the appropriate flow.

- **Swap CSVs for a real DB or vector store**:
  - Keep the repository interface the same, replace the CSV logic with DB/embedding queries.
  - The rest of the agent graph and tools can remain unchanged.

This separation (HTTP → agent entry → graph → tools → repositories → CSV/DB) is what makes the system both understandable and easy to evolve.


