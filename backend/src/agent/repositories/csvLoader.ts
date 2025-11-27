import fs from "node:fs";
import path from "node:path";
import { parse } from "csv-parse/sync";

export function loadCsvRecords<T>(relativePath: string): T[] {
  // Load from canonical normalized CSVs under data3
  const absPath = path.resolve(__dirname, "..", "data3", relativePath);
  const content = fs.readFileSync(absPath, "utf-8");
  return parse(content, {
    columns: true,
    skip_empty_lines: true,
    bom: true,
    trim: true,
  }) as T[];
}

