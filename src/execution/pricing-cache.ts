import { join } from "node:path";
import { readRegularFile } from "../security/fs-safe.js";
import { userConfigHome } from "../user-config.js";
import { parsePricing, type ModelPrice } from "./pricing.js";

export const MODEL_ID = /^[A-Za-z0-9._:/@+-]{1,200}$/;
export const fetchedPath = (source: string, env: NodeJS.ProcessEnv) => join(userConfigHome(env), "pricing", `fetched-${source}.json`);
export function readFetchedCache(source: string, env: NodeJS.ProcessEnv): { fetched_at: number; models: Record<string, ModelPrice> } | undefined {
  try {
    const { data } = readRegularFile(fetchedPath(source, env), { maxBytes: 8 * 1024 * 1024, noFollow: true, accept: st => {
      if ((st.mode & 0o022) || (process.getuid && st.uid !== process.getuid())) throw new Error("Unsafe cache");
    } });
    const value = JSON.parse(data.toString("utf8"));
    if (value.v !== 1 || value.source !== source || !Number.isFinite(value.fetched_at) || value.fetched_at < 0) return;
    const models = parsePricing(JSON.stringify(value.models), "fetched prices");
    if (Object.keys(models).length > 5000) return;
    const provider = source === "openrouter" ? "openai_compatible" : "together";
    for (const [key, price] of Object.entries(models)) {
      if (!key.startsWith(`${provider}:`) || !MODEL_ID.test(key.slice(provider.length + 1)) || price.long || (price.currency && price.currency !== "USD")) return;
      for (const rate of [price.input, price.output, price.cache_read, price.cache_write]) if (rate !== null && (rate <= 0 || rate > 100000)) return;
    }
    return { fetched_at: value.fetched_at, models };
  } catch { return; }
}
