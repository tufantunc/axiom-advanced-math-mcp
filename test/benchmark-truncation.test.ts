import { describe, it, expect, vi } from 'vitest';

// CI installs only the root package, not benchmark/'s dependencies, so the
// OpenAI SDK is absent there. The tests replace the client anyway.
vi.mock('openai', () => ({ default: class {} }));

const { OpenAICompatProvider } = await import('../benchmark/providers/openai-compat.js');

// A reasoning model can spend the whole max_tokens budget thinking and return
// no text (glm-5.4: 4095 of 4096 tokens as reasoning, finish_reason "length").
// That answer grades as wrong; the run must say it was cut off, not missed.

type Completion = {
  choices: { finish_reason: string; message: { content: string | null; tool_calls?: unknown[] } }[];
  usage: { prompt_tokens: number; completion_tokens: number };
};

function providerAnswering(...responses: Completion[]): InstanceType<typeof OpenAICompatProvider> {
  const p = new OpenAICompatProvider({ name: 'fake', model: 'fake-1', apiKey: 'x', baseURL: 'http://127.0.0.1:9' });
  const queue = [...responses];
  (p as unknown as { client: { chat: { completions: { create: () => Promise<Completion> } } } }).client = {
    chat: { completions: { create: async () => queue.shift()! } },
  };
  return p;
}

const usage = { prompt_tokens: 10, completion_tokens: 4096 };

describe('max_tokens truncation is recorded', () => {
  it('marks a baseline that stopped at the cap', async () => {
    const p = providerAnswering({ choices: [{ finish_reason: 'length', message: { content: '' } }], usage });
    const r = await p.runBaseline('q', 4096);
    expect(r.truncated).toBe(true);
    expect(r.text).toBe('');
  });

  it('does not mark a baseline that finished', async () => {
    const p = providerAnswering({ choices: [{ finish_reason: 'stop', message: { content: '\\boxed{3}' } }], usage });
    expect((await p.runBaseline('q', 4096)).truncated).toBe(false);
  });

  it('marks a tool run whose final turn stopped at the cap', async () => {
    const p = providerAnswering({ choices: [{ finish_reason: 'length', message: { content: null } }], usage });
    const r = await p.runWithTools('q', [], async () => '', 4096, 8);
    expect(r.truncated).toBe(true);
  });

  it('does not mark a tool run that finished', async () => {
    const p = providerAnswering({ choices: [{ finish_reason: 'stop', message: { content: '\\boxed{3}' } }], usage });
    expect((await p.runWithTools('q', [], async () => '', 4096, 8)).truncated).toBe(false);
  });
});
