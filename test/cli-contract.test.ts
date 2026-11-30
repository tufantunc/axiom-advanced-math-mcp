import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { VERSION } from '../src/version.js';

interface Run {
  code: number | null;
  stdout: string;
  stderr: string;
}

/**
 * Runs the built CLI with the given args, optionally piping stdin.
 *
 * The timeout and its `finally` are load-bearing, not belt-and-braces: with no
 * arguments the binary is an MCP server that blocks on stdin forever, so a run
 * that never closes would otherwise leave an orphan holding the test runner
 * open. Every path kills the child.
 */
async function cli(args: string[], stdin?: string, timeoutMs = 25_000): Promise<Run> {
  const child = spawn('node', ['dist/cli.js', ...args], {
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (d) => (stdout += d));
  child.stderr.on('data', (d) => (stderr += d));
  // EPIPE when the child exits before consuming everything we wrote is the
  // child's business, not a test failure.
  child.stdin.on('error', () => {});

  const timer = setTimeout(() => child.kill('SIGKILL'), timeoutMs);
  try {
    return await new Promise<Run>((resolve, reject) => {
      child.on('error', reject);
      child.on('close', (code) => resolve({ code, stdout, stderr }));
      if (stdin !== undefined) child.stdin.write(stdin);
      child.stdin.end();
    });
  } finally {
    clearTimeout(timer);
    child.kill('SIGKILL');
  }
}

let workdir: string;

beforeAll(() => {
  if (!existsSync('dist/cli.js')) {
    throw new Error('dist/cli.js missing — run `npm run build` before the integration suite');
  }
  workdir = mkdtempSync(join(tmpdir(), 'axiom-cli-'));
});

afterAll(() => {
  rmSync(workdir, { recursive: true, force: true });
});

describe('CLI — the MCP server still starts with no arguments', () => {
  // THE critical test: adding CLI mode must not break any existing MCP client
  // config, all of which invoke the bin with no arguments.
  it('completes an MCP initialize handshake over stdio', async () => {
    const child = spawn('node', ['dist/cli.js'], { stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '';
    child.stdout.on('data', (d) => (out += d));

    child.stdin.write(
      JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2024-11-05',
          capabilities: {},
          clientInfo: { name: 'cli-contract', version: '1.0.0' },
        },
      }) + '\n'
    );

    try {
      const response = await new Promise<string>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('no MCP response within 20s')), 20_000);
        child.stdout.on('data', () => {
          const line = out.split('\n').find((l) => l.includes('"result"'));
          if (line) {
            clearTimeout(timer);
            resolve(line);
          }
        });
      });

      const parsed = JSON.parse(response);
      expect(parsed.result.serverInfo.name).toBe('axiom-math');
    } finally {
      child.kill('SIGKILL');
    }
  }, 30_000);
});

describe('CLI — compute', () => {
  it('computes and exits 0', async () => {
    const r = await cli(['compute', 'integrate(sin(x)^3,x)']);
    expect(r.code).toBe(0);
    expect(r.stdout).toContain('-cos(x)+cos(x)^3/3');
  }, 30_000);

  it('-q prints exactly the value and nothing else', async () => {
    const r = await cli(['compute', '-q', 'solve(x^2-4=0,x)']);
    expect(r.code).toBe(0);
    // The contract a skill builds on: one line, no decoration.
    expect(r.stdout.trim()).toBe('{-2, 2}');
  }, 30_000);

  it('--json emits a parseable envelope', async () => {
    const r = await cli(['compute', '--json', 'solve(x^2-4=0,x)']);
    expect(r.code).toBe(0);
    const envelope = JSON.parse(r.stdout);
    expect(envelope.success).toBe(true);
    expect(envelope.display).toBe('{-2, 2}');
  }, 30_000);

  // Refused, not evaluated: `2ⁱ²` answered -2 when it was read glyph by glyph.
  it('exits 1 with nothing on stdout for an ambiguous superscript', async () => {
    const r = await cli(['compute', 'simplify(2ⁱ²)']);
    expect(r.code).toBe(1);
    expect(r.stdout).toBe('');
    expect(r.stderr).toContain('`ⁱ²`');
  }, 30_000);

  // Giac silently drops an operator-only exponent (`x^(==)` answers `x`), so
  // compute would return a confident wrong value. The refusal lives beside
  // the superscript one, in the handler both surfaces call. The glyph rows
  // pin the canonical re-scan: the raw problem reads `≠` as operand
  // material, but the canonicalisation that precedes the engine turns it
  // into the `!=` soup — `simplify(x^(≠))` answered 1 (review-measured).
  it.each(['x^(==)', 'x^ (==)', 'simplify(x^(≠))', 'simplify(x^(＝＝))'])(
    'refuses an operand-free caret exponent with exit 1 and clean stdout: %s',
    async (problem) => {
      const r = await cli(['compute', '-q', problem]);
      expect(r.code).toBe(1);
      expect(r.stdout).toBe('');
      expect(r.stderr).toContain('carries no operand');
    },
    30_000
  );

  // `1` is Giac's own "from the right"; it was read as the left.
  it('takes a one-sided limit from the side it is asked for', async () => {
    const r = await cli(['compute', '-q', 'limit(1/x, x, 0, 1)']);
    expect(r.code).toBe(0);
    expect(r.stdout.trim()).toBe('+infinity');
  }, 30_000);

  it('reads the expression from stdin', async () => {
    const r = await cli(['compute', '-q'], 'diff(x^3,x)\n');
    expect(r.code).toBe(0);
    expect(r.stdout.trim()).toBe('3*x^2');
  }, 30_000);

  it('refuses a second positional with exit 1 and clean stdout', async () => {
    // An unquoted expression (`compute x^2 + 1`) arrives as multiple argv
    // entries; the script-facing contract is refusal, not answering the
    // last positional with exit 0.
    const r = await cli(['compute', '2+2', '3+3']);
    expect(r.code).toBe(1);
    expect(r.stdout).toBe('');
    expect(r.stderr).toContain('unexpected extra argument');
  }, 30_000);

  it('exits 1 on a bad expression and keeps stdout clean', async () => {
    const r = await cli(['compute', 'integrate(']);
    expect(r.code).toBe(1);
    expect(r.stdout).toBe('');
    expect(r.stderr).not.toBe('');
  }, 30_000);

  // Giac answers a truncated equation with `[]`, which printed `Result: {}` —
  // "no solutions" — and exited 0.
  it('refuses a truncated equation with exit 1 and clean stdout', async () => {
    const r = await cli(['compute', '--', 'solve(x^2=']);
    expect(r.code).toBe(1);
    expect(r.stdout).toBe('');
    expect(r.stderr).toContain("Malformed equation: '=' has nothing after it");
  }, 30_000);

  // A derivative called as a function: `y'=(y'')(x)` answered c_0 with a
  // Verified mark, and `y'=diff(y)(x)` and `y'=(y)'(x)` answered c_0+t(x).
  // Refused by the handler both surfaces call, so a script gets exit 1 and no
  // value, as an MCP client gets isError.
  it.each([
    ["y'=(y'')(x)", "y''"],
    ["y'=diff(y)(x)", "y'"],
    ["y'=(y)'(x)", "y'"],
    ["y'=(y')(x)+1", "y'"],
  ])(
    'refuses a derivative called as a function with exit 1 and clean stdout: %s',
    async (problem, derivative) => {
      const r = await cli(['compute', '-q', problem]);
      expect(r.code).toBe(1);
      expect(r.stdout).toBe('');
      expect(r.stderr).toContain(
        `it calls the derivative ${derivative} at x, which the CAS does not read as ` +
          `${derivative}(x) — write it ${derivative}, with no argument`
      );
    },
    30_000
  );

  it('-- lets an expression that starts with a minus sign through', async () => {
    const r = await cli(['compute', '-q', '--', '-2+2']);
    expect(r.code).toBe(0);
    expect(r.stdout.trim()).toBe('0');
  }, 30_000);

  it('writes a result larger than the pipe buffer without truncating it', async () => {
    // The regression this pins: the dispatcher used to call process.exit() on
    // the success path, which does not drain an async pipe. This exact
    // expression came out at 65,728 of 181,227 bytes — cut mid-number, exit 0.
    // A silently truncated number is the worst failure this product has, and
    // `ANSWER=$(axiom-math compute -q ...)` is what the agent skill teaches.
    const r = await cli(['compute', '-q', 'expand((x+1)^900)']);
    expect(r.code).toBe(0);
    expect(r.stdout.length).toBeGreaterThan(180_000);
    // The constant term is the last thing Giac prints, so its presence means
    // nothing was lost off the end.
    expect(r.stdout.trim().endsWith('+900*x+1')).toBe(true);
  }, 60_000);

  it('refuses stdin past the input cap instead of buffering it', async () => {
    const r = await cli(['compute', '-q'], 'x'.repeat(40_000));
    expect(r.code).toBe(1);
    expect(r.stdout).toBe('');
    expect(r.stderr).toContain('limit');
  }, 30_000);
});

describe('CLI — verify', () => {
  it('exits 0 for a true claim', async () => {
    const r = await cli(['verify', 'sin(x)^2+cos(x)^2 = 1']);
    expect(r.code).toBe(0);
    expect(r.stdout).toContain('Verified: TRUE');
  }, 30_000);

  it('exits 2 for a false claim', async () => {
    const r = await cli(['verify', 'sin(x)^2+cos(x)^2 = 2']);
    expect(r.code).toBe(2);
  }, 30_000);

  // CLI-seam pin for the combination fix: a symbolic proof no longer borrows
  // exit 2 just because the huge sides overflow parseFloat.
  it('exits 0 for a proven identity whose sides overflow the numeric arm', async () => {
    const r = await cli(['verify', '2^1100 = 2^1100']);
    expect(r.code).toBe(0);
    expect(r.stdout).toContain('Verified: TRUE');
  }, 30_000);

  it('--json exposes the verified field', async () => {
    const r = await cli(['verify', '--json', 'sin(x)^2+cos(x)^2 = 1']);
    expect(r.code).toBe(0);
    expect(JSON.parse(r.stdout).verified).toBe(true);
  }, 30_000);

  it('-q prints just the boolean', async () => {
    const r = await cli(['verify', '-q', 'sin(x)^2+cos(x)^2 = 2']);
    expect(r.code).toBe(2);
    expect(r.stdout.trim()).toBe('false');
  }, 30_000);

  // One residual reader for solve and verify: a true parameterised claim is
  // TRUE (once FALSE, from parseFloat reading `2.0/k*k-2.0` as 2), a wrong one
  // FALSE, and an undecidable residual UNKNOWN with exit 1 — never TRUE.
  it.each([
    ['x=2/k satisfies x*k=2', 0, 'Verified: TRUE'],
    ['x=3/k satisfies x*k=2', 2, 'Verified: FALSE'],
    ['x=abs(k) satisfies x=k', 1, 'Verified: UNKNOWN'],
  ])(
    '%s exits %i',
    async (claim, code, verdict) => {
      const r = await cli(['verify', claim]);
      expect(r.code).toBe(code);
      expect(r.stdout + r.stderr).toContain(verdict);
    },
    30_000
  );

  // Exit 2 is a mathematical verdict. A claim that never got checked must not
  // borrow it: `if axiom-math verify "$c"; then ... else echo "disproved"; fi`
  // would otherwise report a syntax error as a refuted theorem.
  it('exits 1, not 2, for a claim it cannot parse', async () => {
    const r = await cli(['verify', '(((']);
    expect(r.code).toBe(1);
    expect(r.stdout).toBe('');
    expect(r.stderr).toContain('could not check');
  }, 30_000);

  it('exits 1, not 2, for a claim it can parse but cannot evaluate', async () => {
    const r = await cli(['verify', 'x + = 1']);
    expect(r.code).toBe(1);
    expect(r.stdout).toBe('');
  }, 30_000);

  // Giac reads `x^(-1) sin(x)` as its undefined marker `undef(x)` — no error,
  // and two such sides agreed (difference 0), so this used to exit 0 as a
  // verified identity. The refusal lives in verifyHandler, the handler both
  // surfaces call, so MCP refuses identically.
  it('exits 1 with nothing on stdout when a side reads as undefined', async () => {
    const r = await cli(['verify', 'x^(-1) sin(x) = x^(-1) cos(x)']);
    expect(r.code).toBe(1);
    expect(r.stdout).toBe('');
    expect(r.stderr).toContain('could not check');
  }, 30_000);

  it('-q emits no verdict when a side reads as undefined', async () => {
    // A quiet-mode verdict here would be captured as a real one.
    const r = await cli(['verify', '-q', '(f^(+))(x) = (f^(-))(x)']);
    expect(r.code).toBe(1);
    expect(r.stdout).toBe('');
  }, 30_000);

  // The superscript refusal lives in the handlers both surfaces call: pinned
  // here so it cannot move to one surface and leave the CLI evaluating `2ⁱ²`.
  it('exits 1 with nothing on stdout for a claim with an ambiguous superscript', async () => {
    const r = await cli(['verify', 'x⁻¹ sin(x) = x⁻¹ cos(x)']);
    expect(r.code).toBe(1);
    expect(r.stdout).toBe('');
    expect(r.stderr).toContain('more than one reading');
  }, 30_000);

  it('-q emits no verdict at all when the claim could not be checked', async () => {
    // A quiet-mode "false" on stdout would be captured by a script as a real
    // verdict, so nothing may reach stdout on this path.
    const r = await cli(['verify', '-q', '(((']);
    expect(r.code).toBe(1);
    expect(r.stdout).toBe('');
  }, 30_000);
});

describe('CLI — plot', () => {
  it('writes an SVG file', async () => {
    const target = join(workdir, 'wave.svg');
    const r = await cli(['plot', 'sin(x)', '-o', target]);
    expect(r.code).toBe(0);
    expect(readFileSync(target, 'utf8').startsWith('<svg')).toBe(true);
  }, 30_000);

  it('-q prints the path it wrote', async () => {
    const target = join(workdir, 'quiet.svg');
    const r = await cli(['plot', 'sin(x)', '-o', target, '-q']);
    expect(r.stdout.trim()).toBe(target);
  }, 30_000);

  it('--json describes the file', async () => {
    const target = join(workdir, 'meta.svg');
    const r = await cli(['plot', 'sin(x)', '-o', target, '--json']);
    const meta = JSON.parse(r.stdout);
    expect(meta.ok).toBe(true);
    expect(meta.path).toBe(target);
    expect(meta.x_range).toEqual([-10, 10]);
  }, 30_000);

  it('writes the SVG to stdout when stdout is not a TTY and no -o is given', async () => {
    const r = await cli(['plot', 'sin(x)']);
    expect(r.code).toBe(0);
    expect(r.stdout.startsWith('<svg')).toBe(true);
  }, 30_000);

  it('--json without -o succeeds and emits parseable metadata with a null path', async () => {
    const r = await cli(['plot', 'sin(x)', '--json']);
    expect(r.code).toBe(0);
    const meta = JSON.parse(r.stdout);
    expect(meta.ok).toBe(true);
    expect(meta.path).toBeNull();
  }, 30_000);
});

describe('CLI — meta', () => {
  it('--version matches the package version', async () => {
    const r = await cli(['--version']);
    expect(r.code).toBe(0);
    expect(r.stdout.trim()).toBe(VERSION);
  });

  it('--help exits 0 and writes usage to stdout', async () => {
    const r = await cli(['--help']);
    expect(r.code).toBe(0);
    expect(r.stdout).toContain('axiom-math compute');
  });

  it("compute --help exits 0 and documents only compute's own flags", async () => {
    const r = await cli(['compute', '--help']);
    expect(r.code).toBe(0);
    expect(r.stdout).toContain('axiom-math compute');
    expect(r.stdout).toContain('--domain');
    expect(r.stdout).toContain('--precision');
    expect(r.stdout).not.toContain('--method');
    expect(r.stdout).not.toContain('--variable');
    expect(r.stdout).not.toContain('--x-min');
  });

  it("verify --help exits 0 and documents only verify's own flags", async () => {
    const r = await cli(['verify', '--help']);
    expect(r.code).toBe(0);
    expect(r.stdout).toContain('axiom-math verify');
    expect(r.stdout).toContain('--method');
    expect(r.stdout).not.toContain('--domain');
    expect(r.stdout).not.toContain('--precision');
    expect(r.stdout).not.toContain('--variable');
  });

  it("plot --help exits 0 and documents only plot's own flags", async () => {
    const r = await cli(['plot', '--help']);
    expect(r.code).toBe(0);
    expect(r.stdout).toContain('axiom-math plot');
    expect(r.stdout).toContain('--variable');
    expect(r.stdout).toContain('--x-min');
    expect(r.stdout).not.toContain('--domain');
    expect(r.stdout).not.toContain('--method');
  });

  it('rejects an unknown subcommand with usage on stderr, not stdout', async () => {
    const r = await cli(['frobnicate']);
    expect(r.code).toBe(1);
    expect(r.stdout).toBe('');
    expect(r.stderr).toContain('unknown command');
  });

  it('rejects conflicting output modes', async () => {
    const r = await cli(['compute', '2+2', '--json', '-q']);
    expect(r.code).toBe(1);
    expect(r.stderr).toContain('mutually exclusive');
  });
});
