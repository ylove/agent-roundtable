import { join } from "node:path";
import { parseFlags } from "./cli.js";
import { PROVIDER_IDS } from "./provider-ids.js";
import { userConfigHome } from "./user-config.js";
import { mkdirPrivate, writeFileAtomic } from "./security/fs-safe.js";
import { day, readTableLines } from "./usage/table.js";
import { clearPricingMemo, lookupPrice, parsePricing, readUserPricing } from "./execution/pricing.js";
import { MODEL_ID } from "./execution/pricing-cache.js";

export const PRICING_HELP = `Usage: roundtable pricing list [--json]
       roundtable pricing set <model> --input <n> --output <n> [--cache-read <n>] [--cache-write <n>] [--currency <ISO>] [--context <tokens>] [--provider <id>]
       roundtable pricing unset <model> [--provider <id>]

Rates are per million tokens. Writes go to ROUNDTABLE_HOME/pricing.json.
`;
class UsageError extends Error {}
export async function runPricingCli(args: string[]): Promise<number> {
  if (args.includes("--help") || args.includes("-h")) { process.stdout.write(PRICING_HELP); return 0; }
  try {
    const command = args[0];
    if (command === "list") {
      const flags = parseFlags(args.slice(1), { values: [], flags: ["json"] });
      if (typeof flags === "string") throw new UsageError(flags);
      const used = new Map<string, { provider: string; model: string }>();
      for (const line of readTableLines([day(), day(Date.now() - 86400000)])) {
        if (line.model && MODEL_ID.test(line.model)) {
          const provider = line.provider ?? "";
          if (provider && !PROVIDER_IDS.includes(provider as typeof PROVIDER_IDS[number])) continue;
          used.set(`${provider}:${line.model}`, { provider, model: line.model });
        }
      }
      const prices = [], missing = [];
      for (const item of used.values()) {
        const found = lookupPrice(item.model, item);
        if (found && [found.price.input, found.price.output, found.price.cache_read, found.price.cache_write].some(r => r !== null)) prices.push({ ...item, ...found.price, currency: found.price.currency ?? "USD", source: found.source });
        else missing.push({ ...item, command: `roundtable pricing set ${item.model} --input <n> --output <n>${item.provider ? ` --provider ${item.provider}` : ""}` });
      }
      if (flags.json) process.stdout.write(JSON.stringify({ prices, missing }) + "\n");
      else {
        for (const p of prices) process.stdout.write(`${p.provider} ${p.model}: input ${p.input ?? "?"}, output ${p.output ?? "?"}, cache-read ${p.cache_read ?? "?"}, cache-write ${p.cache_write ?? "?"} ${p.currency}/1M; context ${p.context ?? "?"}; ${p.source}\n`);
        if (missing.length) process.stdout.write("Models used WITHOUT a price:\n");
        for (const m of missing) process.stdout.write(`${m.provider} ${m.model}: ${m.command}\n`);
      }
      return 0;
    }
    if (command !== "set" && command !== "unset") throw new UsageError("Choose list, set or unset.");
    if (process.env.ROUNDTABLE_PRICING_FILE) throw new UsageError("ROUNDTABLE_PRICING_FILE is set; edit that file instead.");
    const model = args[1];
    if (!model || !MODEL_ID.test(model)) throw new UsageError("Model id must match ^[A-Za-z0-9._:/@+-]{1,200}$.");
    const flags = parseFlags(args.slice(2), { values: command === "set" ? ["input", "output", "cache-read", "cache-write", "currency", "context", "provider"] : ["provider"], flags: [] });
    if (typeof flags === "string") throw new UsageError(flags);
    if (flags.provider && !PROVIDER_IDS.includes(flags.provider as typeof PROVIDER_IDS[number])) throw new UsageError("Unknown provider id.");
    const key = flags.provider ? `${flags.provider}:${model}` : model;
    const models = readUserPricing(process.env, true);
    if (command === "unset") delete models[key];
    else {
      const price: Record<string, unknown> = {};
      for (const name of ["input", "output", "cache-read", "cache-write"]) {
        if (flags[name] === undefined) {
          if (name === "input" || name === "output") throw new UsageError(`--${name} is required.`);
          continue;
        }
        const value = Number(flags[name]);
        if (typeof flags[name] !== "string" || !(flags[name] as string).trim() || !Number.isFinite(value) || value < 0 || value > 100000) throw new UsageError(`--${name} must be a finite number from 0 to 100000.`);
        price[name.replaceAll("-", "_")] = value;
      }
      if (flags.currency !== undefined) price.currency = flags.currency;
      if (flags.context !== undefined) price.context = Number(flags.context);
      try { Object.defineProperty(models, key, { value: parsePricing(JSON.stringify({ [key]: price }))[key], enumerable: true, configurable: true, writable: true }); }
      catch (e) { throw new UsageError((e as Error).message); }
    }
    const home = userConfigHome();
    mkdirPrivate(home);
    writeFileAtomic(join(home, "pricing.json"), JSON.stringify(models, null, 2) + "\n", 0o600);
    clearPricingMemo();
    process.stdout.write(`${command === "set" ? "Set" : "Removed"} ${key}\n`);
    return 0;
  } catch (e) {
    process.stderr.write(`roundtable pricing: ${e instanceof UsageError ? e.message : "Unable to read or write user pricing file."}\n`);
    return e instanceof UsageError ? 2 : 1;
  }
}
