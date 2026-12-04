// Claude list prices retain the previous table (2026-10-06 skill, checked 2026-10-15).
// Sonnet 5.5 cache reads retain the conservative skill rate; cache writes use 5-minute rates.
// New published rates use the sources recorded below; DeepSeek uses peak prices.
import type { ModelPrice, PricingTable } from "./pricing.js";

const rates = (input: number, output: number, cache_read: number, cache_write: number): ModelPrice => ({
  input,
  output,
  cache_read,
  cache_write,
});

const UNKNOWN: ModelPrice = { input: null, output: null, cache_read: null, cache_write: null };

const OPUS_4X = rates(5, 25, 0.5, 6.25);
const OPUS_4_LEGACY = rates(15, 75, 1.5, 18.75);
const SONNET_4X = rates(3, 15, 0.3, 3.75);

export const BUILTIN_PRICING: PricingTable = Object.freeze({
  "claude-fable-5-1": rates(10, 50, 0.25, 12.5),
  "claude-mythos-5-1": rates(10, 50, 0.25, 12.5),
  "claude-fable-5": rates(10, 50, 1, 12.5),
  "claude-mythos-5": rates(10, 50, 1, 12.5),
  "claude-opus-5-5": rates(4, 20, 0.2, 5),
  "claude-opus-5": rates(5, 25, 0.5, 6.25),
  "claude-opus-4-8": OPUS_4X,
  "claude-opus-4-7": OPUS_4X,
  "claude-opus-4-6": OPUS_4X,
  "claude-opus-4-5": OPUS_4X,
  "claude-opus-4-1": OPUS_4_LEGACY,
  "claude-opus-4-0": OPUS_4_LEGACY,
  "claude-opus-4": OPUS_4_LEGACY,
  "claude-sonnet-5-5": rates(2, 10, 0.2, 2.5),
  "claude-sonnet-5": rates(2, 10, 0.2, 2.5),
  "claude-sonnet-4-6": SONNET_4X,
  "claude-sonnet-4-5": SONNET_4X,
  "claude-sonnet-4-0": SONNET_4X,
  "claude-sonnet-4": SONNET_4X,
  "claude-haiku-5-5": { ...rates(0.1, 0.5, 0.01, 0.125), long: { above_tokens: 100_000, ...rates(0.5, 2.5, 0.05, 0.625) } },
  "claude-haiku-4-5": rates(1, 5, 0.1, 1.25),
  "claude-3-5-haiku": rates(0.8, 4, 0.08, 1),
  "gpt-6.2-astra": { input: 8.00, output: 40.00, cache_read: 0.40, cache_write: null, long: { above_tokens: 272000, input: 16.00, cache_read: 0.80, output: 60.00, cache_write: null } },
  "gpt-6.2-sol": { input: 2.00, output: 10.00, cache_read: 0.10, cache_write: null, long: { above_tokens: 272000, input: 4.00, cache_read: 0.20, output: 15.00, cache_write: null } },
  "gpt-6-astra": { input: 10.00, output: 50.00, cache_read: 1.00, cache_write: null, long: { above_tokens: 272000, input: 20.00, cache_read: 2.00, output: 75.00, cache_write: null } },
  "gpt-6.1-sol": { input: 2.00, output: 10.00, cache_read: 0.10, cache_write: null, long: { above_tokens: 272000, input: 4.00, cache_read: 0.20, output: 15.00, cache_write: null } },
  "gpt-6.1-terra": { input: 1.00, output: 5.00, cache_read: 0.05, cache_write: null, long: { above_tokens: 272000, input: 2.00, cache_read: 0.10, output: 7.50, cache_write: null } },
  "gpt-6-luna": { input: 0.10, output: 0.50, cache_read: 0.01, cache_write: null, long: { above_tokens: 272000, input: 0.20, cache_read: 0.02, output: 0.75, cache_write: null } },
  "gpt-6-sol": { input: 2.00, output: 10.00, cache_read: 0.20, cache_write: null, long: { above_tokens: 272000, input: 4.00, cache_read: 0.40, output: 15.00, cache_write: null } },
  "gpt-5.6-sol": { input: 4.00, output: 20.00, cache_read: 0.40, cache_write: null, long: { above_tokens: 272000, input: 8.00, cache_read: 0.80, output: 30.00, cache_write: null } },
  "gpt-5.6-terra": { input: 2.00, output: 12.00, cache_read: 0.20, cache_write: null, long: { above_tokens: 272000, input: 4.00, cache_read: 0.40, output: 18.00, cache_write: null } },
  "gpt-5.6-luna": { input: 0.20, output: 1.20, cache_read: 0.02, cache_write: null, long: { above_tokens: 272000, input: 0.40, cache_read: 0.04, output: 1.80, cache_write: null } },
  "gpt-5.5": { input: 5.00, output: 30.00, cache_read: 0.50, cache_write: null, long: { above_tokens: 272000, input: 10.00, cache_read: 1.00, output: 45.00, cache_write: null } },
  "gpt-5.4": { input: 2.50, output: 15.00, cache_read: 0.25, cache_write: null, long: { above_tokens: 272000, input: 5.00, cache_read: 0.50, output: 22.50, cache_write: null } },
  "gpt-5.4-mini": { input: 0.75, output: 4.50, cache_read: 0.075, cache_write: null },
  "gpt-5.4-nano": { input: 0.20, output: 1.25, cache_read: 0.02, cache_write: null },
  "gpt-5-mini": { input: 0.25, output: 2.00, cache_read: 0.025, cache_write: null },
  "gpt-4.1": { input: 2.00, output: 8.00, cache_read: 0.50, cache_write: null },
  "deepseek-flash": { input: 0.3, output: 1.2, cache_read: 0.006, cache_write: null, context: 1000000 },
  "deepseek-v4-flash": { input: 0.3, output: 1.2, cache_read: 0.006, cache_write: null, context: 1000000 },
  "subq-savant-1.4": { input: 0.10, output: 0.50, cache_read: 0.01, cache_write: null, context: 4000000 },
  "deepseek-v4-pro": { input: 1.32, output: 3.96, cache_read: 0.044, cache_write: null, context: 1000000 },
  "deepseek-ai/deepseek-r1": { input: 3.75, output: 10, cache_read: null, cache_write: null },
  // Defaults with no recorded published prices.
  "zai-org/GLM-5.3": UNKNOWN,
  "qwen/qwen3-235b-a22b-instruct-2507": UNKNOWN,
  "qwen3:14b": UNKNOWN,
});

export const BUILTIN_PRICE_METADATA = {
  "gpt-6.2-astra": {
    "as_of": "2026-12-01",
    "source": "https://developers.openai.com/api/docs/pricing"
  },
  "gpt-6.2-sol": {
    "as_of": "2026-12-01",
    "source": "https://developers.openai.com/api/docs/pricing"
  },
  "gpt-6-astra": {
    "as_of": "2026-12-01",
    "source": "https://developers.openai.com/api/docs/pricing"
  },
  "gpt-6.1-sol": {
    "as_of": "2026-12-01",
    "source": "https://developers.openai.com/api/docs/pricing"
  },
  "gpt-6.1-terra": {
    "as_of": "2026-12-01",
    "source": "https://developers.openai.com/api/docs/pricing"
  },
  "gpt-6-luna": {
    "as_of": "2026-12-01",
    "source": "https://developers.openai.com/api/docs/pricing"
  },
  "gpt-6-sol": {
    "as_of": "2026-12-01",
    "source": "https://developers.openai.com/api/docs/pricing"
  },
  "gpt-5.6-sol": {
    "as_of": "2026-12-01",
    "source": "https://developers.openai.com/api/docs/pricing"
  },
  "gpt-5.6-terra": {
    "as_of": "2026-12-01",
    "source": "https://developers.openai.com/api/docs/pricing"
  },
  "gpt-5.6-luna": {
    "as_of": "2026-12-01",
    "source": "https://developers.openai.com/api/docs/pricing"
  },
  "gpt-5.5": {
    "as_of": "2026-12-01",
    "source": "https://developers.openai.com/api/docs/pricing"
  },
  "gpt-5.4": {
    "as_of": "2026-12-01",
    "source": "https://developers.openai.com/api/docs/pricing"
  },
  "gpt-5.4-mini": {
    "as_of": "2026-12-01",
    "source": "https://developers.openai.com/api/docs/pricing"
  },
  "gpt-5.4-nano": {
    "as_of": "2026-12-01",
    "source": "https://developers.openai.com/api/docs/pricing"
  },
  "gpt-5-mini": {
    "as_of": "2026-12-01",
    "source": "https://developers.openai.com/api/docs/pricing"
  },
  "gpt-4.1": {
    "as_of": "2026-12-01",
    "source": "https://developers.openai.com/api/docs/pricing"
  },
  "deepseek-flash": {
    "as_of": "2026-12-01",
    "source": "https://api-docs.deepseek.com/quick_start/pricing"
  },
  "deepseek-v4-flash": {
    "as_of": "2026-12-01",
    "source": "https://api-docs.deepseek.com/quick_start/pricing"
  },
  "deepseek-v4-pro": {
    "as_of": "2026-12-01",
    "source": "https://api-docs.deepseek.com/quick_start/pricing"
  },
  "deepseek-ai/deepseek-r1": {
    "as_of": "2026-12-01",
    "source": "https://replicate.com/pricing"
  },
  "subq-savant-1.4": {
    "as_of": "2026-12-03",
    "source": "https://subq.ai/"
  }
} as const;
