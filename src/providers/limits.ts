/** Shared output ceilings for provider calls and provider judgment. */
export const PROVIDER_MAX_TOKENS: Readonly<Record<string, number>> = {
  anthropic: 32_000, openai: 32_768, replicate: 16_384, together: 16_384, openai_compatible: 16_384, ollama: 8192,
  // SubQ counts reasoning inside max_tokens and recommends a budget above 16k.
  subq: 32_768,
};

export const MAX_REQUEST_TOKENS = Math.max(...Object.values(PROVIDER_MAX_TOKENS));
