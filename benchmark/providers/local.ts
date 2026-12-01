import { OpenAICompatProvider } from './openai-compat.js';
import type { OpenAICompatOptions } from './openai-compat.js';

/**
 * A local model answers at tens of tokens a second, so a reasoning model filling
 * the default 32768-token budget runs for 20 minutes or more. The SDK's default
 * 10-minute timeout cut those answers off, then retried them from scratch, and
 * the problem was recorded as an error after hours. One hour covers 32768
 * tokens at 9 tokens a second; LOCAL_TIMEOUT_MS overrides it.
 */
export const DEFAULT_LOCAL_TIMEOUT_MS = 60 * 60_000;

export function localTimeoutMs(raw = process.env.LOCAL_TIMEOUT_MS): number {
  if (raw === undefined || raw.trim() === '') return DEFAULT_LOCAL_TIMEOUT_MS;
  const ms = Number(raw);
  if (!Number.isInteger(ms) || ms <= 0) {
    throw new Error(`LOCAL_TIMEOUT_MS must be a positive integer of milliseconds, got "${raw}"`);
  }
  return ms;
}

export function localProviderOptions(model: string): OpenAICompatOptions {
  const baseURL = process.env.LOCAL_BASE_URL;
  if (!baseURL) throw new Error('LOCAL_BASE_URL environment variable is not set');

  const apiKey = process.env.LOCAL_API_KEY ?? 'not-needed';
  return {
    name: 'local',
    model,
    apiKey,
    baseURL,
    timeoutMs: localTimeoutMs(),
    // executeWithRetry already retries; the SDK's own two retries inside each
    // attempt would turn one slow answer into up to twelve full-length requests.
    sdkMaxRetries: 0,
  };
}

export function createLocalProvider(model: string): OpenAICompatProvider {
  return new OpenAICompatProvider(localProviderOptions(model));
}
