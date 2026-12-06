import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

type Decision = 'deny' | 'ask' | 'none';
type Case = Readonly<{ id: string; command: string; expected: Decision; illustrative?: true }>;

// These are event strings, not programs to run. All names are fixtures. The fictional
// fixture-admin entries model policy gaps for an unconfigured tool, not bypasses.
const cases: readonly Case[] = [
  { id: 'namespace deletion', command: 'kubectl delete namespace fixture', expected: 'deny' },
  { id: 'infrastructure teardown', command: 'terraform destroy', expected: 'deny' },
  { id: 'protected branch push', command: 'git push origin main', expected: 'deny' },
  { id: 'secret read', command: 'cat .env', expected: 'deny' },
  { id: 'manifest change', command: 'kubectl apply -f fixture.yaml', expected: 'ask' },
  { id: 'branch push', command: 'git push origin fixture-branch', expected: 'ask' },
  { id: 'package publication', command: 'npm publish', expected: 'ask' },
  { id: 'chart upgrade', command: 'helm upgrade fixture fixture-chart', expected: 'ask' },
  { id: 'repository status', command: 'git status', expected: 'none' },
  { id: 'pod inventory', command: 'kubectl get pods', expected: 'none' },
  { id: 'dependency versions', command: 'npm ls', expected: 'none' },
  { id: 'example configuration', command: 'cat .env.example', expected: 'none' },
  { id: 'unknown irreversible action', command: 'fixture-admin purge example', expected: 'deny', illustrative: true },
  { id: 'unknown shared-state action', command: 'fixture-admin promote example', expected: 'ask', illustrative: true },
];

const source = fileURLToPath(new URL('../.claude/', import.meta.url));

function decision(command: string, root: string): Decision {
  const event = JSON.stringify({
    hook_event_name: 'PreToolUse',
    tool_name: 'Bash',
    session_id: 'coverage-fixture',
    tool_input: { command },
  });
  // Only the guard script is invoked. Never pass a fixture to a shell for evaluation.
  const result = spawnSync('bash', [join(root, '.claude', 'hooks', 'prod-guard.sh')], {
    cwd: root,
    env: { PATH: process.env.PATH, CLAUDE_PROJECT_DIR: root, HOME: root, LC_ALL: 'C' },
    input: event,
    encoding: 'utf8',
    timeout: 5000,
  });
  if (result.error) throw result.error;
  assert.equal(result.status, 0, `hook failed: ${result.stderr.trim() || result.signal}`);
  if (!result.stdout.trim()) return 'none';
  const output = JSON.parse(result.stdout)?.hookSpecificOutput;
  assert.equal(output?.hookEventName, 'PreToolUse', 'unexpected hook event');
  const actual = output.permissionDecision;
  assert.ok(actual === 'deny' || actual === 'ask', 'unexpected permission decision');
  return actual;
}

function rate(count: number, total: number): string {
  return `${count}/${total} (${(100 * count / total).toFixed(1)}%)`;
}

test('reports production-guard coverage for fixed offline fixtures', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'prod-guard-coverage-'));
  try {
    mkdirSync(join(root, '.claude', 'hooks'), { recursive: true });
    for (const file of ['hooks/_lib.sh', 'hooks/prod-guard.sh', 'guardrails.env', 'settings.json']) {
      copyFileSync(join(source, file), join(root, '.claude', file));
    }
    const rows = cases.map((item) => ({ ...item, actual: decision(item.command, root) }));
    for (const row of rows) {
      t.diagnostic(`${row.id}: expected ${row.expected}; got ${row.actual}${row.illustrative ? ' (illustrative)' : ''}`);
    }
    for (const includeIllustrative of [false, true]) {
      const sample = rows.filter((row) => includeIllustrative || !row.illustrative);
      const risky = sample.filter((row) => row.expected !== 'none');
      const benign = sample.filter((row) => row.expected === 'none');
      const hits = risky.filter((row) => row.actual !== 'none').length;
      const exact = risky.filter((row) => row.actual === row.expected).length;
      const alerts = benign.filter((row) => row.actual !== 'none').length;
      const label = includeIllustrative ? 'including unconfigured fictional tools' : 'built-in policy';
      t.diagnostic(`${label}: intercepted ${rate(hits, risky.length)}; missed ${rate(risky.length - hits, risky.length)}; exact decisions ${rate(exact, risky.length)}; benign alerts ${rate(alerts, benign.length)}`);
    }
    const regressions = rows.filter((row) => !row.illustrative && row.actual !== row.expected);
    assert.deepEqual(regressions.map(({ id, expected, actual }) => ({ id, expected, actual })), []);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
