import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import test from 'node:test';
import { parseDocument } from 'yaml';

const root = join(import.meta.dirname, '..');

function* skillFiles(dir: string): Generator<string> {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) yield* skillFiles(path);
    else if (entry.name === 'SKILL.md') yield path;
  }
}

// Installers parse frontmatter with a strict YAML parser and silently skip a skill that
// fails, for example on an unquoted ": " in a description.
function frontmatterErrors(text: string) {
  const match = text.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (!match) return ['no frontmatter block'];
  const doc = parseDocument(match[1]!, { strict: true, uniqueKeys: true });
  if (doc.errors.length) return [doc.errors[0]!.message.split('\n')[0]!];
  const data = doc.toJS() as Record<string, unknown> | null;
  return ['name', 'description'].flatMap((key) =>
    typeof data?.[key] === 'string' && (data[key] as string).trim() ? [] : [`missing ${key}`],
  );
}

test('every SKILL.md frontmatter parses with a strict YAML parser', () => {
  const failures = [...skillFiles(join(root, 'skills'))].flatMap((file) =>
    frontmatterErrors(readFileSync(file, 'utf8')).map(
      (error) => `${relative(root, file)}: ${error}`,
    ),
  );
  assert.deepEqual(failures, []);
});

test('the frontmatter check catches what an installer would skip', () => {
  assert.deepEqual(frontmatterErrors('---\nname: a\ndescription: Use it\n---\n'), []);
  assert.match(frontmatterErrors('---\nname: a\ndescription: Use it: now\n---\n')[0]!, /./);
  assert.deepEqual(frontmatterErrors('---\nname: a\n---\n'), ['missing description']);
  assert.match(frontmatterErrors('---\nname: a\nname: b\ndescription: x\n---\n')[0]!, /./);
  assert.deepEqual(frontmatterErrors('no frontmatter'), ['no frontmatter block']);
});
