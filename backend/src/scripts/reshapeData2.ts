import fs from "node:fs";
import path from "node:path";
import { parse } from "csv-parse/sync";
import { stringify } from "csv-stringify/sync";

type Row = string[];

const ROOT = path.resolve(__dirname, "..");
const DATA2_DIR = path.join(ROOT, "agent", "data2");
const DATA3_DIR = path.join(ROOT, "agent", "data3");

ensureDir(DATA3_DIR);

interface RawPart extends Record<string, string> {
  part_name: string;
  part_id: string;
  mpn_id: string;
  part_price: string;
  install_difficulty: string;
  install_time: string;
  symptoms: string;
  appliance_types: string;
  replace_parts: string;
  brand: string;
  availability: string;
  install_video_url: string;
  product_url: string;
}

interface CanonicalPart {
  part_id: string;
  mpn_id: string;
  title: string;
  description: string;
  appliance_type: string;
  brand: string;
  price: string;
  availability: string;
  install_difficulty: string;
  install_time_minutes: string;
  symptoms: string;
  product_url: string;
  install_video_url: string;
  appliance_tags: string;
  replace_parts: string;
  raw_symptoms: string;
}

interface RawModel extends Record<string, string> {
  model_url: string;
  model_name: string;
  partselect_numbers: string;
  part_names: string;
  manufacturer_numbers: string;
  part_availability: string;
  parts_count: string;
  symptoms_count: string;
  video_names: string;
  video_urls: string;
  videos_count: string;
  appliance_type: string;
}

interface CanonicalModel {
  model_id: string;
  model_name: string;
  appliance_type: string;
  brand: string;
  model_title: string;
  category: string;
  model_url: string;
  parts_count: string;
  symptoms_count: string;
  videos_count: string;
  partselect_numbers: string;
  manufacturer_numbers: string;
  part_names: string;
  part_availability: string;
  video_names: string;
  video_urls: string;
  common_symptoms: string;
}

interface CompatibilityRow {
  model_id: string;
  part_id: string;
  source: string;
  note: string;
}

interface TroubleshootingRow {
  id: string;
  appliance_type: string;
  brand: string;
  symptom: string;
  title: string;
  content: string;
  likely_part_ids: string;
  severity: string;
  safety_notes: string;
  referenced_components: string;
  reference_url: string;
  repair_video_url: string;
}

interface BlogRow {
  id: string;
  appliance_type: string;
  brand: string;
  topic: string;
  title: string;
  body: string;
  related_symptoms: string;
  related_part_ids: string;
  url: string;
}

run();

function run() {
  const parts = buildParts();
  const { models, compatibility } = buildModels();
  const troubleshooting = buildTroubleshooting();
  const blogs = buildBlogs();

  const files: Array<{ name: string; rows: unknown[]; columns: string[] }> = [
    {
      name: "parts.csv",
      rows: parts,
      columns: Object.keys(parts[0] ?? {}),
    },
    {
      name: "models.csv",
      rows: models,
      columns: Object.keys(models[0] ?? {}),
    },
    {
      name: "compatibility.csv",
      rows: compatibility,
      columns: Object.keys(compatibility[0] ?? {}),
    },
    {
      name: "troubleshooting.csv",
      rows: troubleshooting,
      columns: Object.keys(troubleshooting[0] ?? {}),
    },
    {
      name: "blog_kb.csv",
      rows: blogs,
      columns: Object.keys(blogs[0] ?? {}),
    },
  ];

  files.forEach(({ name, rows, columns }) => {
    const csv = stringify(rows, { header: true, columns });
    fs.writeFileSync(path.join(DATA3_DIR, name), csv, "utf-8");
    console.log(`Wrote ${rows.length} rows to ${name}`);
  });
}

function buildParts(): CanonicalPart[] {
  const rows = readCsvRows(path.join(DATA2_DIR, "all_parts.csv"));
  const columns = [
    "part_name",
    "part_id",
    "mpn_id",
    "part_price",
    "install_difficulty",
    "install_time",
    "symptoms",
    "appliance_types",
    "replace_parts",
    "brand",
    "availability",
    "install_video_url",
    "product_url",
  ] satisfies Array<keyof RawPart>;

  const partMap = new Map<string, CanonicalPart>();

  rows.forEach((row) => {
    if (!row.length || row[0] === "part_name") {
      return;
    }
    const record = toRecord<RawPart>(columns, row);
    const rawPartId = record.part_id?.trim().toLowerCase() ?? "";
    if (!rawPartId || rawPartId === "part_id") {
      return;
    }
    if (record.part_name?.toLowerCase().includes("part_name")) {
      return;
    }
    const partId = normalizePartId(record.part_id);
    if (!partId) {
      return;
    }
    const canonical: CanonicalPart = {
      part_id: partId,
      mpn_id: record.mpn_id.trim(),
      title: record.part_name.trim(),
      description: buildPartDescription(record),
      appliance_type: inferApplianceType(record.appliance_types),
      brand: normalizeBrand(record.brand),
      price: normalizePrice(record.part_price),
      availability: record.availability.trim(),
      install_difficulty: normalizeDifficulty(record.install_difficulty),
      install_time_minutes: String(parseInstallTime(record.install_time) ?? ""),
      symptoms: normalizeSymptomList(record.symptoms).join(", "),
      product_url: record.product_url.trim(),
      install_video_url: record.install_video_url.trim(),
      appliance_tags: record.appliance_types.trim(),
      replace_parts: record.replace_parts.trim(),
      raw_symptoms: record.symptoms.trim(),
    };

    const existing = partMap.get(partId);
    if (existing) {
      partMap.set(partId, mergeParts(existing, canonical));
    } else {
      partMap.set(partId, canonical);
    }
  });

  return Array.from(partMap.values()).sort((a, b) =>
    a.part_id.localeCompare(b.part_id)
  );
}

function buildModels(): {
  models: CanonicalModel[];
  compatibility: CompatibilityRow[];
} {
  const dishwasherModels = readModelsCsv("dishwasher_models.csv", "Dishwasher");
  const refrigeratorModels = readModelsCsv("refrigerator_models.csv", "Refrigerator");
  const allModels = [...dishwasherModels, ...refrigeratorModels];

  const dishwasherSymptoms = readModelSymptoms("dishwasher_models_symptoms.csv");
  const refrigeratorSymptoms = readModelSymptoms("refrigerator_models_symptoms.csv");
  const symptomMap = new Map<string, Set<string>>([
    ...dishwasherSymptoms,
    ...refrigeratorSymptoms,
  ]);

  const uniqueModels = new Map<string, CanonicalModel>();
  const compatSet = new Set<string>();
  const compatibility: CompatibilityRow[] = [];

  allModels.forEach((raw) => {
    const modelId = extractModelId(raw.model_name);
    if (!modelId) {
      return;
    }
    const brand = extractBrand(raw.model_name);
    const applianceType = raw.appliance_type;
    const commonSymptoms = Array.from(
      symptomMap.get(modelId) ?? []
    ).join(" | ");

    const canonical: CanonicalModel = {
      model_id: modelId,
      model_name: raw.model_name.trim(),
      appliance_type: applianceType,
      brand,
      model_title: raw.model_name.trim(),
      category: deriveCategory(raw.model_name, applianceType),
      model_url: raw.model_url.trim(),
      parts_count: raw.parts_count,
      symptoms_count: raw.symptoms_count,
      videos_count: raw.videos_count,
      partselect_numbers: normalizeList(raw.partselect_numbers).join(", "),
      manufacturer_numbers: normalizeList(raw.manufacturer_numbers).join(", "),
      part_names: normalizeList(raw.part_names).join("; "),
      part_availability: normalizeList(raw.part_availability).join("; "),
      video_names: normalizeList(raw.video_names).join("; "),
      video_urls: normalizeList(raw.video_urls).join("; "),
      common_symptoms: commonSymptoms,
    };

    const existing = uniqueModels.get(modelId);
    if (existing) {
      uniqueModels.set(modelId, mergeModels(existing, canonical));
    } else {
      uniqueModels.set(modelId, canonical);
    }

    const parts = normalizeList(raw.partselect_numbers)
      .map(normalizePartId)
      .filter((id): id is string => Boolean(id));
    parts.forEach((partId) => {
      const key = `${modelId}::${partId}`;
      if (compatSet.has(key)) {
        return;
      }
      compatSet.add(key);
      compatibility.push({
        model_id: modelId,
        part_id: partId,
        source: "data2_models",
        note: `Derived from ${raw.model_name}`,
      });
    });
  });

  const models = Array.from(uniqueModels.values()).sort((a, b) =>
    a.model_id.localeCompare(b.model_id)
  );

  return { models, compatibility };
}

function buildTroubleshooting(): TroubleshootingRow[] {
  const rows = readCsvObjects(path.join(DATA2_DIR, "all_repairs.csv"));

  return rows.map((row, index) => {
    const applianceType = capitalize(row.Product ?? "ALL");
    const symptom = row.symptom?.trim() ?? "General issue";
    const description = row.description?.trim() ?? "";
    const percentage = row.percentage ? ` (affects ~${row.percentage}% of cases)` : "";
    const difficulty = row.difficulty ? ` Difficulty: ${row.difficulty}.` : "";
    const content = `${description}${percentage}${difficulty}`;

    return {
      id: `repair_${String(index + 1).padStart(4, "0")}`,
      appliance_type: applianceType,
      brand: "ALL",
      symptom,
      title: `${applianceType}: ${symptom}`,
      content,
      likely_part_ids: "",
      severity: inferSeverity(row.percentage),
      safety_notes: "Always unplug the appliance (and shut off water for dishwashers) before servicing.",
      referenced_components: row.parts ?? "",
      reference_url: row.symptom_detail_url ?? "",
      repair_video_url: row.repair_video_url ?? "",
    };
  });
}

function buildBlogs(): BlogRow[] {
  const rows = readCsvObjects(path.join(DATA2_DIR, "partselect_blogs.csv"));

  return rows.map((row, index) => {
    const title = row.title?.trim() ?? "";
    const url = row.url?.trim() ?? "";
    const applianceType = inferApplianceFromTitle(title);
    const brand = inferBrandFromTitle(title);
    const topic = inferTopicFromTitle(title);
    const body = `Summary placeholder: "${title}". Visit ${url} for the full article.`;
    const relatedSymptoms = inferSymptomsFromTitle(title).join(", ");

    return {
      id: `blog_${String(index + 1).padStart(4, "0")}`,
      appliance_type: applianceType,
      brand,
      topic,
      title,
      body,
      related_symptoms: relatedSymptoms,
      related_part_ids: "",
      url,
    };
  });
}

function readModelsCsv(fileName: string, applianceType: string): RawModel[] {
  const rows = readCsvRows(path.join(DATA2_DIR, fileName));
  const columns: string[] = [
    "model_url",
    "model_name",
    "partselect_numbers",
    "part_names",
    "manufacturer_numbers",
    "part_availability",
    "parts_count",
    "symptoms_count",
    "video_names",
    "video_urls",
    "videos_count",
  ];

  return rows
    .filter((row) => row.length && row[0] !== "model_url")
    .map((row) => {
    const record = toRecord<RawModel>(columns, row);
    return { ...record, appliance_type: applianceType };
    });
}

function readModelSymptoms(fileName: string): Map<string, Set<string>> {
  const rows = readCsvRows(path.join(DATA2_DIR, fileName));
  const map = new Map<string, Set<string>>();
  rows.forEach((row, index) => {
    if (index === 0 || row.length < 3) {
      return;
    }
    const modelName = row[1] ?? "";
    const modelId = extractModelId(modelName);
    if (!modelId) {
      return;
    }
    const symptom = row[2]?.trim();
    if (!symptom || symptom.startsWith("[") || symptom.startsWith("Videos")) {
      return;
    }
    if (!map.has(modelId)) {
      map.set(modelId, new Set());
    }
    map.get(modelId)!.add(symptom);
  });
  return map;
}

function readCsvRows(filePath: string): Row[] {
  const content = fs.readFileSync(filePath, "utf-8");
  return parse(content, {
    columns: false,
    skip_empty_lines: true,
    bom: true,
    relax_quotes: true,
    relax_column_count: true,
    trim: true,
  }) as Row[];
}

function readCsvObjects(filePath: string): Array<Record<string, string>> {
  const content = fs.readFileSync(filePath, "utf-8");
  return parse(content, {
    columns: true,
    skip_empty_lines: true,
    bom: true,
    relax_quotes: true,
    relax_column_count: true,
    trim: true,
  }) as Array<Record<string, string>>;
}

function toRecord<T extends Record<string, string>>(
  columns: string[],
  row: string[]
): T {
  const record: Record<string, string> = {};
  columns.forEach((column, index) => {
    record[column] = row[index] ?? "";
  });
  return record as T;
}

function buildPartDescription(record: RawPart): string {
  const parts: string[] = [];
  if (record.part_name) {
    parts.push(record.part_name.trim());
  }
  if (record.brand || record.appliance_types) {
    const applianceText = record.appliance_types
      ? record.appliance_types.replace(/\.$/, "")
      : "";
    parts.push(
      `Suitable for ${[record.brand, applianceText].filter(Boolean).join(" ")} appliances.`
    );
  }
  if (record.symptoms) {
    parts.push(`Common symptoms: ${record.symptoms}.`);
  }
  if (record.replace_parts) {
    parts.push(`Replaces: ${record.replace_parts}.`);
  }
  return parts.join(" ");
}

function normalizePartId(value: string): string {
  const trimmed = value?.trim();
  if (!trimmed) {
    return "";
  }
  if (/^PS\d+/i.test(trimmed)) {
    return trimmed.toUpperCase();
  }
  if (/^\d+$/.test(trimmed)) {
    return `PS${trimmed}`;
  }
  return trimmed.toUpperCase();
}

function normalizePrice(value: string): string {
  const num = Number(value?.replace(/[^0-9.]/g, ""));
  return Number.isFinite(num) ? num.toFixed(2) : "";
}

function normalizeDifficulty(value: string): string {
  const upper = value?.trim().toUpperCase();
  if (!upper) {
    return "";
  }
  if (upper.includes("REALLY")) {
    return "EASY";
  }
  if (upper.includes("EASY")) {
    return "EASY";
  }
  if (upper.includes("BIT DIFFICULT") || upper.includes("DIFFICULT")) {
    return "HARD";
  }
  if (upper.includes("MODERATE")) {
    return "MEDIUM";
  }
  return upper;
}

function parseInstallTime(value: string): number | null {
  if (!value) {
    return null;
  }
  const numbers = value.match(/\d+/g)?.map(Number) ?? [];
  const first = numbers[0];
  if (numbers.length === 1 && typeof first === "number") {
    return first;
  }
  if (numbers.length >= 2 && typeof first === "number") {
    const last = numbers[numbers.length - 1] ?? first;
    return Math.round((first + last) / 2);
  }
  if (/less than 15/i.test(value)) {
    return 15;
  }
  return null;
}

function normalizeSymptomList(value: string): string[] {
  return value
    ? value
        .split(/[|,]/)
        .map((entry) => entry.trim())
        .filter(Boolean)
    : [];
}

function inferApplianceType(value: string): string {
  const lower = value?.toLowerCase() ?? "";
  if (lower.includes("refrigerator") || lower.includes("fridge")) {
    return "Refrigerator";
  }
  if (lower.includes("dishwasher")) {
    return "Dishwasher";
  }
  if (lower.includes("washer")) {
    return "Washer";
  }
  return "General";
}

function normalizeList(value: string): string[] {
  if (!value) {
    return [];
  }
  return value
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean);
}

function normalizeBrand(value: string): string {
  if (!value) {
    return "";
  }
  return value
    .split(/\s+/)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1).toLowerCase())
    .join(" ");
}

function extractModelId(modelName: string): string {
  const trimmed = modelName?.trim();
  if (!trimmed) {
    return "";
  }
  const match = trimmed.match(/^([^\s]+)/);
  return match?.[1] ? match[1].replace(/[()]/g, "") : "";
}

function extractBrand(modelName: string): string {
  const withoutId = modelName.replace(extractModelId(modelName), "").trim();
  if (!withoutId) {
    return "Unknown";
  }
  const tokens = withoutId.split(/\s+/);
  const multiWordBrands = new Set(["General Electric", "Magic Chef"]);

  for (let i = 0; i < tokens.length; i++) {
    const tokenRaw = tokens[i] ?? "";
    const token = tokenRaw.replace(/[()-]/g, "");
    if (!token) continue;
    const nextRaw = tokens[i + 1] ?? "";
    const next = nextRaw.replace(/[()-]/g, "");
    const combined = `${token} ${next}`.trim();
    if (multiWordBrands.has(combined)) {
      return combined;
    }
    if (isBrandKeyword(token)) {
      return token;
    }
  }
  return "Unknown";
}

function isBrandKeyword(value: string): boolean {
  const normalized = value.toLowerCase();
  const brands = [
    "kenmore",
    "whirlpool",
    "maytag",
    "general",
    "electric",
    "ge",
    "kitchenaid",
    "lg",
    "samsung",
    "frigidaire",
    "bosch",
    "amana",
    "electrolux",
    "hotpoint",
    "admiral",
    "thermador",
    "beko",
    "blomberg",
    "caloric",
  ];
  if (normalized === "general") {
    return false;
  }
  return brands.includes(normalized);
}

function deriveCategory(modelName: string, applianceType: string): string {
  if (modelName.toLowerCase().includes("french door")) {
    return "French Door Refrigerator";
  }
  if (modelName.toLowerCase().includes("built-in")) {
    return `Built-in ${applianceType}`;
  }
  return `${applianceType} Model`;
}

function mergeParts(base: CanonicalPart, update: CanonicalPart): CanonicalPart {
  const merged: CanonicalPart = { ...base };
  (Object.keys(base) as Array<keyof CanonicalPart>).forEach((key) => {
    if (!merged[key] && update[key]) {
      merged[key] = update[key];
    }
  });
  return merged;
}

function mergeModels(base: CanonicalModel, update: CanonicalModel): CanonicalModel {
  const merged: CanonicalModel = { ...base };
  (Object.keys(base) as Array<keyof CanonicalModel>).forEach((key) => {
    if (!merged[key] && update[key]) {
      merged[key] = update[key];
    }
  });
  if (update.common_symptoms) {
    const combined = new Set(
      [base.common_symptoms, update.common_symptoms]
        .join(" | ")
        .split("|")
        .map((entry) => entry.trim())
        .filter(Boolean)
    );
    merged.common_symptoms = Array.from(combined).join(" | ");
  }
  return merged;
}

function inferSeverity(percentage: string | undefined): string {
  if (!percentage) {
    return "MEDIUM";
  }
  const value = Number(percentage);
  if (!Number.isFinite(value)) {
    return "MEDIUM";
  }
  if (value >= 25) return "HIGH";
  if (value >= 10) return "MEDIUM";
  return "LOW";
}

function inferApplianceFromTitle(title: string): string {
  const lower = title.toLowerCase();
  if (lower.includes("dishwasher")) return "Dishwasher";
  if (lower.includes("fridge") || lower.includes("refrigerator")) return "Refrigerator";
  if (lower.includes("washer")) return "Washer";
  if (lower.includes("dryer")) return "Dryer";
  if (lower.includes("oven") || lower.includes("range")) return "Cooking";
  return "ALL";
}

function inferBrandFromTitle(title: string): string {
  const brands = [
    "Samsung",
    "Whirlpool",
    "LG",
    "Frigidaire",
    "Bosch",
    "GE",
    "KitchenAid",
    "Maytag",
    "Kenmore",
    "Amana",
  ];
  for (const brand of brands) {
    if (title.toLowerCase().includes(brand.toLowerCase())) {
      return brand;
    }
  }
  return "Generic";
}

function inferTopicFromTitle(title: string): string {
  const lower = title.toLowerCase();
  if (lower.includes("error code")) return "error_code";
  if (lower.includes("not working") || lower.includes("won't")) return "troubleshooting";
  if (lower.includes("how to clean")) return "maintenance";
  if (lower.includes("install")) return "installation";
  if (lower.includes("reset")) return "reset";
  return "general";
}

function inferSymptomsFromTitle(title: string): string[] {
  const lower = title.toLowerCase();
  const symptoms: string[] = [];
  const keywords: Array<[string, string]> = [
    ["not draining", "not draining"],
    ["not working", "not working"],
    ["not making ice", "not making ice"],
    ["leaking", "leaking"],
    ["error code", "error code"],
    ["won't start", "won't start"],
    ["not heating", "not heating"],
  ];
  keywords.forEach(([needle, label]) => {
    if (lower.includes(needle)) {
      symptoms.push(label);
    }
  });
  return symptoms;
}

function capitalize(value: string): string {
  if (!value) return "";
  return value.charAt(0).toUpperCase() + value.slice(1).toLowerCase();
}

function ensureDir(dirPath: string) {
  if (!fs.existsSync(dirPath)) {
    fs.mkdirSync(dirPath, { recursive: true });
  }
}

