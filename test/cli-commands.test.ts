import { describe, it, expect, beforeAll, afterEach, afterAll, vi } from 'vitest';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { runCommand } from '../src/cli/commands.js';
import { giacEngine } from '../src/server/giac/index.js';
import { MAX_EXPRESSION_LENGTH } from '../src/server/tools/limits.js';

let out: string[] = [];
let err: string[] = [];
let stdoutRaw: string[] = [];
let workdir: string;

beforeAll(async () => {
  await giacEngine.initialize();
  workdir = mkdtempSync(join(tmpdir(), 'axiom-cmd-'));
});

afterEach(() => {
  vi.restoreAllMocks();
  out = [];
  err = [];
  stdoutRaw = [];
});

/**
 * Captures what the command writes, so we assert on stdout/stderr separately.
 *
 * `plot` without `-o` writes the SVG straight to `process.stdout.write`
 * rather than `console.log`, so this spies on both — `out`/`err` for the
 * console-based paths, `stdoutRaw` for the raw-stdout one.
 */
function capture(): void {
  vi.spyOn(console, 'log').mockImplementation((...a: unknown[]) => {
    out.push(a.map(String).join(' '));
  });
  vi.spyOn(console, 'error').mockImplementation((...a: unknown[]) => {
    err.push(a.map(String).join(' '));
  });
  vi.spyOn(process.stdout, 'write').mockImplementation((chunk: unknown) => {
    stdoutRaw.push(typeof chunk === 'string' ? chunk : String(chunk));
    return true;
  });
}

/**
 * Swaps `process.stdin` for a stub stream, returning a restore function.
 *
 * `process.stdin` is a configurable own property, so this can safely
 * `defineProperty` over it for the duration of one test.
 */
function stubStdin(stream: { isTTY?: boolean } & NodeJS.ReadableStream): () => void {
  const original = Object.getOwnPropertyDescriptor(process, 'stdin')!;
  Object.defineProperty(process, 'stdin', { value: stream, configurable: true });
  return () => Object.defineProperty(process, 'stdin', original);
}

/** Overrides `process.stdout.isTTY` for the duration of one test. */
function withStdoutTTY(isTTY: boolean): () => void {
  const original = process.stdout.isTTY;
  Object.defineProperty(process.stdout, 'isTTY', { value: isTTY, configurable: true });
  return () =>
    Object.defineProperty(process.stdout, 'isTTY', { value: original, configurable: true });
}

describe('runCommand — compute', () => {
  it('prints the value and exits 0 in quiet mode', async () => {
    capture();
    const code = await runCommand({
      kind: 'compute',
      expression: 'solve(x^2-4=0,x)',
      output: 'quiet',
    });
    expect(code).toBe(0);
    expect(out.join('\n').trim()).toBe('{-2, 2}');
  }, 30_000);

  // Quiet prints display alone, so a qualified answer reached a script with the
  // qualification nowhere. stdout stays the one value; every envelope warning,
  // whichever handler raised it, is stderr's.
  it.each([
    ['isprime(2^61-1)', 'true', ['Warning: 2305843009213693951 is a probable prime']],
    ['1/0', 'Infinity', ['Warning: the result is infinite.']],
    ['isprime(2^53-111)', 'true', []],
    ['isprime(2^53+1)', 'false', []],
  ])(
    'quiet %s prints %s, with its warnings on stderr',
    async (expression, value, warnings) => {
      capture();
      const code = await runCommand({ kind: 'compute', expression, output: 'quiet' });
      expect(code).toBe(0);
      expect(out).toEqual([value]);
      expect(err).toHaveLength(warnings.length);
      warnings.forEach((w, i) => expect(err[i]).toContain(w));
    },
    30_000
  );

  it('exits 1 on a bad expression and writes nothing to stdout', async () => {
    capture();
    const code = await runCommand({ kind: 'compute', expression: 'integrate(', output: 'text' });
    expect(code).toBe(1);
    expect(out).toEqual([]);
    expect(err.length).toBeGreaterThan(0);
  }, 30_000);

  // The same argument checks as over MCP: a dropped bound used to print `x*y`
  // to stdout with exit 0, where a script capturing it could not tell.
  it('refuses a misread calculus call on stderr, with nothing on stdout', async () => {
    capture();
    const code = await runCommand({
      kind: 'compute',
      expression: 'integrate(x, y, z)',
      output: 'text',
    });
    expect(code).toBe(1);
    expect(out).toEqual([]);
    expect(err.join('\n')).toContain('integrate takes a lower and an upper bound — got only "z"');
  }, 30_000);

  // Each printed a number to stdout with exit 0: `order_size(x)`, the
  // principal value 0, a derivative in y, `diff(x^2,12)`, and a worker trap.
  it.each([
    ['taylor(exp(1/x),x,0,3)', 'expanding exp(1/x) to order 3 at x = 0'],
    ['integrate(1/(x-1),x,0,2)', 'the integral diverges'],
    ['diff(2x+y)', 'more than one symbol (x, y)'],
    // stderr carries the JSON envelope, so the quotes around the name are escaped.
    ['diff(x^2, DIGITS)', String.raw`\"DIGITS\" is a value`],
    ['diff(x^2, plus_inf)', String.raw`\"plus_inf\" is a constant`],
    ['diff(exp(sin(x*y))*cos(x+y)/(1+x^2+y^2),[x,y],6)', 'is more than this computes'],
    // Printed `x` and `sin(1/x)`; the third trapped the worker.
    ['taylor(x+x^4*exp(1/x),x,0,3)', 'which has no finite limit there'],
    ['taylor(sin(1/x),x,0,3)', 'which has no finite limit there'],
    ['diff(exp(sin(x*y))*cos(x+y)/(1+x^2+y^2),x,15)', 'to order 15 of this expression is more'],
  ])(
    'quiet %s is refused on stderr, with nothing on stdout',
    async (expression, message) => {
      capture();
      const code = await runCommand({ kind: 'compute', expression, output: 'quiet' });
      expect(code).toBe(1);
      expect(out).toEqual([]);
      expect(err.join('\n')).toContain(message);
    },
    30_000
  );

  it.each([
    ['taylor(x^4,x,0,3)', '0'],
    ['integrate(1/sqrt(abs(x)),x,-1,1)', '4'],
    ['diff(3t^2)', '3*2*t'],
  ])(
    'quiet %s prints %s',
    async (expression, value) => {
      capture();
      const code = await runCommand({ kind: 'compute', expression, output: 'quiet' });
      expect(code).toBe(0);
      expect(out).toEqual([value]);
    },
    30_000
  );
});

describe('runCommand — verify', () => {
  it('exits 0 for a true claim', async () => {
    capture();
    const code = await runCommand({
      kind: 'verify',
      claim: 'sin(x)^2+cos(x)^2 = 1',
      output: 'quiet',
    });
    expect(code).toBe(0);
    expect(out.join('').trim()).toBe('true');
  }, 30_000);

  it('exits 2 for a false claim', async () => {
    capture();
    const code = await runCommand({
      kind: 'verify',
      claim: 'sin(x)^2+cos(x)^2 = 2',
      output: 'quiet',
    });
    expect(code).toBe(2);
    expect(out.join('').trim()).toBe('false');
  }, 30_000);

  // Verified TRUE, exit 0, where compute refuses the series: the same
  // reading on both surfaces, and an unchecked claim is exit 1 with nothing
  // on stdout, saying why on stderr.
  it.each(['taylor(x+x^4*exp(1/x),x,0,3) = x', 'taylor(x+x^4*exp(1/x),x=0,3) = x'])(
    '%s cannot be checked',
    async (claim) => {
      capture();
      expect(await runCommand({ kind: 'verify', claim, output: 'quiet' })).toBe(1);
      expect(out).toEqual([]);
      expect(err.join('\n')).toContain('could not check the claim');
      err = [];
      expect(await runCommand({ kind: 'verify', claim, output: 'text' })).toBe(1);
      expect(out).toEqual([]);
      expect(err.join('\n')).toContain('which has no finite limit there');
    },
    30_000
  );

  // The substitution residual is read by the same reader as solve's self-check:
  // `x=2/k` leaves 2/k*k-2, exactly 0, which parseFloat once read as 2 (FALSE).
  // TRUE is exit 0 / "true", FALSE exit 2 / "false", and an undecidable
  // residual (abs(k)-k) exit 1 with nothing on stdout — never TRUE.
  it.each([
    ['x=2/k satisfies x*k=2', 0, 'true'],
    ['x=3/k satisfies x*k=2', 2, 'false'],
    ['x=abs(k) satisfies x=k', 1, ''],
    // The Hessian determinant of x^2+y^2: UNKNOWN once, the side being more
    // than one diff call. Read through compute on both surfaces.
    ['diff(x^2+y^2,x,2)*diff(x^2+y^2,y,2)-(diff(x^2+y^2,x,y))^2 = 4', 0, 'true'],
    ['diff(x^2+y^2,x,2)*diff(x^2+y^2,y,2)-(diff(x^2+y^2,x,y))^2 = 5', 2, 'false'],
    ['derivative(x^2,x) = 2*x', 0, 'true'],
  ])(
    '%s exits %i in quiet mode',
    async (claim, code, stdout) => {
      capture();
      expect(await runCommand({ kind: 'verify', claim, output: 'quiet' })).toBe(code);
      expect(out.join('').trim()).toBe(stdout);
    },
    30_000
  );

  it('text mode still reports the verdict through the exit code', async () => {
    capture();
    const code = await runCommand({
      kind: 'verify',
      claim: 'sin(x)^2+cos(x)^2 = 2',
      output: 'text',
    });
    expect(code).toBe(2);
    expect(out.join('\n')).toContain('Verified: FALSE');
  }, 30_000);
});

describe('runCommand — plot', () => {
  it('writes the file and prints its path in quiet mode', async () => {
    capture();
    const target = join(workdir, 'p.svg');
    const code = await runCommand({
      kind: 'plot',
      expression: 'sin(x)',
      out: target,
      output: 'quiet',
    });
    expect(code).toBe(0);
    expect(out.join('').trim()).toBe(target);
    expect(readFileSync(target, 'utf8').startsWith('<svg')).toBe(true);
  }, 30_000);

  it('refuses to write the SVG to a terminal when there is no -o', async () => {
    capture();
    const restore = withStdoutTTY(true);
    try {
      await expect(
        runCommand({ kind: 'plot', expression: 'sin(x)', output: 'text' })
      ).rejects.toThrow(/refusing to write SVG to a terminal/);
    } finally {
      restore();
    }
    expect(out).toEqual([]);
    expect(stdoutRaw).toEqual([]);
  }, 30_000);

  it('writes the SVG to stdout (not console.log) when stdout is not a TTY', async () => {
    capture();
    const restore = withStdoutTTY(false);
    try {
      const code = await runCommand({ kind: 'plot', expression: 'sin(x)', output: 'text' });
      expect(code).toBe(0);
    } finally {
      restore();
    }
    // The SVG goes to the raw stdout spy, never through console.log.
    expect(out).toEqual([]);
    expect(stdoutRaw.join('').startsWith('<svg')).toBe(true);
  }, 30_000);

  it('--json succeeds without -o even when stdout is a TTY, since it prints metadata not SVG', async () => {
    capture();
    const restore = withStdoutTTY(true);
    try {
      const code = await runCommand({ kind: 'plot', expression: 'sin(x)', output: 'json' });
      expect(code).toBe(0);
    } finally {
      restore();
    }
    expect(stdoutRaw).toEqual([]);
    const meta = JSON.parse(out.join('\n'));
    expect(meta.ok).toBe(true);
    expect(meta.path).toBeNull();
    expect(meta.expression).toBe('sin(x)');
  }, 30_000);
});

describe('runCommand — stdin input', () => {
  it('refuses to hang when stdin is a TTY and no positional is given', async () => {
    const fakeStdin = Object.assign(new Readable({ read() {} }), { isTTY: true });
    const restore = stubStdin(fakeStdin);
    try {
      await expect(runCommand({ kind: 'compute', output: 'quiet' })).rejects.toThrow(
        /no expression given — pass it as an argument or pipe it on stdin/
      );
    } finally {
      restore();
      fakeStdin.destroy();
    }
  }, 30_000);

  it('reads the expression from piped stdin when no positional is given', async () => {
    capture();
    const fakeStdin = Object.assign(Readable.from(['2+2']), { isTTY: false });
    const restore = stubStdin(fakeStdin);
    try {
      const code = await runCommand({ kind: 'compute', output: 'quiet' });
      expect(code).toBe(0);
      expect(out.join('').trim()).toBe('4');
    } finally {
      restore();
    }
  }, 30_000);
});

describe('resolveInput — input length cap (shared by compute, verify and plot)', () => {
  it('rejects an over-limit expression before evaluating it, writing nothing to stdout', async () => {
    capture();
    const tooLong = '1+'.repeat(MAX_EXPRESSION_LENGTH); // well past the 8192-char cap
    await expect(
      runCommand({ kind: 'compute', expression: tooLong, output: 'quiet' })
    ).rejects.toThrow(new RegExp(`${MAX_EXPRESSION_LENGTH}-character limit`));
    expect(out).toEqual([]);
  }, 30_000);
});

afterAll(() => {
  rmSync(workdir, { recursive: true, force: true });
});
