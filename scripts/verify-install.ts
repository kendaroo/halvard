// Checks what the plugin marketplaces install: the repository itself. Every entry point the
// Claude and Codex manifests name exists, the versions agree, documentation links resolve,
// and the hook entry guards a fresh repository for both harnesses.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const json = (path: string) =>
  JSON.parse(readFileSync(join(root, path), 'utf8')) as Record<string, unknown>;

const version = json('package.json').version;
for (const manifest of ['.claude-plugin/plugin.json', '.codex-plugin/plugin.json']) {
  assert.equal(json(manifest).version, version, `${manifest} version differs from package.json`);
}

const codex = json('.codex-plugin/plugin.json') as {
  skills: string;
  hooks: string;
  mcpServers: string;
};
const marketplace = json('.claude-plugin/marketplace.json') as { plugins: { source: string }[] };
const targets = [
  codex.skills,
  codex.hooks,
  codex.mcpServers,
  ...marketplace.plugins.map((p) => p.source),
  'bin/halvard.ts',
];
for (const hooks of ['hooks/hooks.json', 'hooks/codex.json']) {
  for (const match of readFileSync(join(root, hooks), 'utf8').matchAll(
    /\$\{(?:CLAUDE_)?PLUGIN_ROOT\}\/([\w./-]+)/g,
  )) {
    targets.push(match[1]!);
  }
}
const servers = (
  json(codex.mcpServers) as { mcpServers: Record<string, { args?: string[]; cwd?: string }> }
).mcpServers;
for (const server of Object.values(servers)) {
  assert.equal(server.cwd, '.', 'the Codex MCP server must run from the plugin root');
  targets.push(...(server.args ?? []).filter((arg) => arg.endsWith('.ts')));
}
for (const target of targets) {
  assert.ok(target && existsSync(resolve(root, target)), `manifest target missing: ${target}`);
}

for (const doc of [
  'README.md',
  'CONTRIBUTING.md',
  'docs/architecture.md',
  'docs/flow.md',
  'docs/configuration.md',
  'docs/factory.md',
  'docs/install.md',
  'docs/usage.md',
  'docs/troubleshooting.md',
]) {
  for (const match of readFileSync(join(root, doc), 'utf8').matchAll(/\]\(([^)]+)\)/g)) {
    const target = match[1]!.split('#')[0];
    if (!target || /^[a-z]+:/i.test(target)) continue;
    assert.ok(
      existsSync(resolve(root, doc, '..', target)),
      `documentation link missing: ${doc} -> ${target}`,
    );
  }
}

const temporary = mkdtempSync(join(tmpdir(), 'halvard-verify-'));
try {
  const app = join(temporary, 'app');
  execFileSync('git', ['init', '-q', '--initial-branch=main', app]);
  const env = { ...process.env, HALVARD_DATA: join(temporary, 'data') };
  const hook = (harness: string, payload: Record<string, unknown>) => {
    const run = spawnSync(process.execPath, [join(root, 'bin/hook.ts'), harness], {
      input: JSON.stringify({ cwd: app, session_id: 'verify', ...payload }),
      encoding: 'utf8',
      env,
    });
    assert.equal(run.status, 0, run.stderr);
    return JSON.parse(run.stdout) as { hookSpecificOutput?: Record<string, string> };
  };
  for (const harness of ['claude', 'codex']) {
    const start = hook(harness, { hook_event_name: 'SessionStart' });
    assert.match(start.hookSpecificOutput!.additionalContext!, /skills\/halvard\/SKILL\.md/);
    const write = hook(harness, {
      hook_event_name: 'PreToolUse',
      tool_name: 'Write',
      tool_input: { file_path: 'source.txt', content: 'change' },
    });
    assert.equal(write.hookSpecificOutput!.permissionDecision, 'deny');
  }
  console.log(
    'Plugin manifests, entry points and documentation links check out; the hook guards main for Claude and Codex.',
  );
} finally {
  rmSync(temporary, { recursive: true, force: true });
}
