import { describe, it, expect, vi, afterEach } from 'vitest';

// CI installs only the root package, not benchmark/'s dependencies, so the
// OpenAI SDK is absent there. These tests only read the options.
vi.mock('openai', () => ({ default: class {} }));

const { localProviderOptions, localTimeoutMs, DEFAULT_LOCAL_TIMEOUT_MS } = await import(
  '../benchmark/providers/local.js'
);
const { clientOptions } = await import('../benchmark/providers/openai-compat.js');

afterEach(() => vi.unstubAllEnvs());

// A local reasoning model writing 32768 tokens at ~27 tokens a second runs
// ~20 minutes; the SDK's 10-minute default cut inkling-2-mini's answer off.
describe('local provider timeout', () => {
  it('gives the client an hour and no SDK-internal retries by default', () => {
    vi.stubEnv('LOCAL_BASE_URL', 'http://127.0.0.1:1234/v1');
    vi.stubEnv('LOCAL_TIMEOUT_MS', '');
    expect(DEFAULT_LOCAL_TIMEOUT_MS).toBe(3_600_000);
    expect(clientOptions(localProviderOptions('m'))).toMatchObject({
      baseURL: 'http://127.0.0.1:1234/v1',
      timeout: 3_600_000,
      maxRetries: 0,
    });
  });

  it('takes LOCAL_TIMEOUT_MS', () => {
    vi.stubEnv('LOCAL_BASE_URL', 'http://127.0.0.1:1234/v1');
    vi.stubEnv('LOCAL_TIMEOUT_MS', '7200000');
    expect(clientOptions(localProviderOptions('m'))).toMatchObject({ timeout: 7_200_000 });
  });

  it.each(['abc', '0', '-5', '1.5'])('refuses LOCAL_TIMEOUT_MS=%s', (raw) => {
    expect(() => localTimeoutMs(raw)).toThrow(/positive integer/);
  });

  it('leaves the SDK defaults alone for other OpenAI-compatible providers', () => {
    const opts = clientOptions({ name: 'zai', model: 'm', apiKey: 'x', baseURL: 'http://127.0.0.1:9' });
    expect(opts).not.toHaveProperty('timeout');
    expect(opts).not.toHaveProperty('maxRetries');
  });
});
