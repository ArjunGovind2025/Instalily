export interface ModelNumberHelpInfo {
  appliance_type: string | "All";
  url: string;
  description: string;
}

const FRIDGE_MODEL_HELP: ModelNumberHelpInfo = {
  appliance_type: "Refrigerator",
  url: "https://www.partselect.com/Find-Your-Refrigerator-Model-Number/",
  description:
    "Step‑by‑step guide for finding your refrigerator model number on the rating tag or serial label.",
};

const WASHER_MODEL_HELP: ModelNumberHelpInfo = {
  appliance_type: "Washer",
  url: "https://www.partselect.com/Find-Your-Washer-Model-Number/",
  description:
    "Step‑by‑step guide for finding your washer model number on the control panel, door frame, or back panel.",
};

/**
 * Lightweight helper “tool” that returns the best links for helping a customer
 * locate their appliance model number on PartSelect.
 *
 * The agent can call this when it needs to ask the user for a model number,
 * or when a user explicitly asks “Where is my model number on a Whirlpool fridge?”
 */
export function getModelNumberHelp(
  applianceHint?: string
): ModelNumberHelpInfo[] {
  const hint = applianceHint?.toLowerCase() ?? "";

  const results: ModelNumberHelpInfo[] = [];

  const mentionsFridge =
    hint.includes("fridge") || hint.includes("refrigerator");
  const mentionsWasher =
    hint.includes("washer") || hint.includes("washing machine");

  if (mentionsFridge) {
    results.push(FRIDGE_MODEL_HELP);
  }
  if (mentionsWasher) {
    results.push(WASHER_MODEL_HELP);
  }

  // If we couldn't infer the appliance type, provide both links.
  if (!results.length) {
    results.push(FRIDGE_MODEL_HELP, WASHER_MODEL_HELP);
  }

  return results;
}


