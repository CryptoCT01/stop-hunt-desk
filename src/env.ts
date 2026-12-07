// Loads ./.env into process.env (only if not already set). Values are never logged.
import { readFileSync } from "fs";
import { join } from "path";
export const ROOT = join(import.meta.dir, "..");
export function loadEnv(file = join(ROOT, ".env")) {
  try {
    for (const line of readFileSync(file, "utf8").split("\n")) {
      const m = line.match(/^\s*(?:export\s+)?([A-Z0-9_]+)\s*=\s*["']?(.*?)["']?\s*$/);
      if (m && !process.env[m[1]]) process.env[m[1]] = m[2];
    }
  } catch {}
}
/** Remove anything that looks like a secret before it is stored or shown. */
export function scrub(s: string): string {
  let out = s.replace(/sk-or-[\w-]+/g, "[key]");
  for (const k of ["CMC_API_KEY", "OPENROUTER_API_KEY"]) { const v = process.env[k]; if (v && v.length > 8) out = out.split(v).join("[key]"); }
  return out;
}
