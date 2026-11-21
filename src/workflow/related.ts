import { lstatSync, readFileSync } from 'node:fs';
import { posix } from 'node:path';

const SCRIPT = /\.(?:[cm]?[jt]sx?)$/;
const SCRIPT_EXTENSIONS = ['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.mts', '.cts'];
// A relative specifier in an import, export ... from, dynamic import or require.
const SCRIPT_IMPORT = /(?:\bfrom|\bimport|\brequire\s*\()\s*\(?\s*['"](\.{1,2}\/[^'"\n]+)['"]/g;
const GO_IMPORT_BLOCK = /^import\s*\(([\s\S]*?)^\)/gm;
const GO_IMPORT_LINE = /^import\s+(?:[\w.]+\s+)?"([^"]+)"/gm;
// Larger files are generated or vendored; their import lines are not worth reading.
const READ_LIMIT = 1024 * 1024;

function read(root: string, file: string) {
  try {
    const path = posix.join(root, file);
    const stat = lstatSync(path);
    return stat.isFile() && stat.size <= READ_LIMIT ? readFileSync(path, 'utf8') : '';
  } catch {
    return '';
  }
}

function scriptImports(file: string, text: string, known: Set<string>) {
  const found: string[] = [];
  for (const [, specifier] of text.matchAll(SCRIPT_IMPORT)) {
    const base = posix.normalize(posix.join(posix.dirname(file), specifier!));
    const candidates = [
      base,
      ...SCRIPT_EXTENSIONS.map((extension) => base + extension),
      ...SCRIPT_EXTENSIONS.map((extension) => `${base}/index${extension}`),
    ];
    const hit = candidates.find((candidate) => known.has(candidate));
    if (hit) found.push(hit);
  }
  return found;
}

// The package folders, relative to the root, that a Go file imports from this module.
function goImports(text: string, module: string) {
  const paths = [
    ...[...text.matchAll(GO_IMPORT_BLOCK)].flatMap(([, block]) =>
      [...block!.matchAll(/"([^"]+)"/g)].map((match) => match[1]!),
    ),
    ...[...text.matchAll(GO_IMPORT_LINE)].map((match) => match[1]!),
  ];
  return paths.flatMap((path) =>
    path === module ? ['.'] : path.startsWith(`${module}/`) ? [path.slice(module.length + 1)] : [],
  );
}

// A file:line citation, such as internal/proxy/proxy.go:88 or `./a.ts:3-9`.
const CITATION = /(?<![\w./-])((?:\.{1,2}\/)?[\w.-]+(?:\/[\w.-]+)*\.[\w]+):\d+/g;

// The files a changed file cites by path and line, repository-relative or relative to it.
function citations(file: string, text: string, known: Set<string>) {
  const found: string[] = [];
  for (const [, path] of text.matchAll(CITATION)) {
    const hit = [
      posix.normalize(path!),
      posix.normalize(posix.join(posix.dirname(file), path!)),
    ].find((candidate) => known.has(candidate));
    if (hit) found.push(hit);
  }
  return found;
}

const isTest = (file: string) =>
  /(?:^|\/)(?:tests?|__tests__)\//.test(file) || /[._-](?:test|spec)\.[^/]+$|_test\.go$/.test(file);

// The files a reviewer needs beside the changed ones: the files they cite as file:line,
// their tests, the files that import them and the files they import, in that order. One
// hop over import lines, for TypeScript, JavaScript and Go; other languages get citations
// and tests by name only.
export function relatedFiles(root: string, files: string[], changed: string[]) {
  const known = new Set(files);
  const module = read(root, 'go.mod').match(/^module\s+(\S+)/m)?.[1];
  const imports = new Map<string, string[]>();
  for (const file of files) {
    if (SCRIPT.test(file)) {
      imports.set(file, scriptImports(file, read(root, file), known));
    } else if (module && file.endsWith('.go')) {
      // A Go import names a package, which stands for its folder's non-test files.
      const folders = new Set(goImports(read(root, file), module));
      imports.set(
        file,
        files.filter(
          (other) => other.endsWith('.go') && !isTest(other) && folders.has(posix.dirname(other)),
        ),
      );
    }
  }
  const cited: string[] = [];
  const tests: string[] = [];
  const importers: string[] = [];
  const imported: string[] = [];
  for (const file of changed) {
    cited.push(...citations(file, read(root, file), known));
    const stem = posix.basename(file).replace(/\.[^.]+$/, '');
    tests.push(
      ...files.filter(
        (other) =>
          isTest(other) &&
          other !== file &&
          posix.basename(other).replace(/(?:[._-](?:test|spec))?\.[^.]+$/, '') === stem,
      ),
    );
    for (const [other, targets] of imports) {
      if (targets.includes(file)) importers.push(other);
    }
    imported.push(...(imports.get(file) ?? []));
  }
  const skip = new Set(changed);
  return [...new Set([...cited, ...tests, ...importers, ...imported])].filter(
    (file) => !skip.has(file),
  );
}
