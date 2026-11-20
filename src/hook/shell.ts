// A small reading of shell commands: enough to spot shipping, obvious writes on a
// protected branch and Halvard's own runner calls. It is not a security boundary; the
// harness's permission rules and the ask on shipping are.

export interface ParsedShell {
  // The words of each simple command, quotes removed.
  segments: string[][];
  // Output redirected to a file other than /dev/null.
  redirects: boolean;
  // $(...), backticks or variables, which hide what runs.
  opaque: boolean;
}

const SEPARATORS = new Set([';', '&&', '||', '|', '&', '\n']);

export function parseShell(command: string): ParsedShell {
  const segments: string[][] = [[]];
  let word = '';
  let quoted = false;
  let redirects = false;
  let opaque = false;
  let quote: '"' | "'" | null = null;
  const push = () => {
    if (word || quoted) segments.at(-1)!.push(word);
    word = '';
    quoted = false;
  };
  for (let i = 0; i < command.length; i++) {
    const c = command[i]!;
    if (quote) {
      if (c === quote) quote = null;
      else {
        if (quote === '"' && (c === '$' || c === '`')) opaque = true;
        word += c;
      }
      continue;
    }
    if (c === "'" || c === '"') {
      quote = c;
      quoted = true;
      continue;
    }
    if (c === '\\' && i + 1 < command.length) {
      word += command[++i];
      continue;
    }
    if (c === '$' || c === '`') opaque = true;
    if (c === '#' && !word) {
      while (i + 1 < command.length && command[i + 1] !== '\n') i++;
      continue;
    }
    if (c === '>') {
      push();
      // A descriptor copy, as in 2>&1, writes no file and adds no words.
      if (command[i + 1] === '&') {
        const last = segments.at(-1)!;
        if (/^\d$/.test(last.at(-1) ?? '')) last.pop();
        i += 2;
        while (/[\d-]/.test(command[i] ?? '')) i++;
        i--;
        continue;
      }
      if (command[i + 1] === '>') i++;
      let j = i + 1;
      while (command[j] === ' ') j++;
      let target = '';
      while (j < command.length && !/[\s;&|]/.test(command[j]!)) target += command[j++];
      if (target !== '/dev/null') redirects = true;
      // A descriptor before the redirect, as in 2>file, is not a word of the command.
      const last = segments.at(-1)!;
      if (/^\d$/.test(last.at(-1) ?? '')) last.pop();
      i = j - 1;
      continue;
    }
    const two = command.slice(i, i + 2);
    if (two === '&&' || two === '||') {
      push();
      segments.push([]);
      i++;
      continue;
    }
    if (SEPARATORS.has(c) || c === '(' || c === ')') {
      push();
      segments.push([]);
      continue;
    }
    if (/\s/.test(c)) {
      push();
      continue;
    }
    word += c;
  }
  push();
  return { segments: segments.filter((s) => s.length), redirects, opaque };
}

// Leading environment assignments and wrappers that run the next word.
const WRAPPERS = new Set(['sudo', 'env', 'nohup', 'time', 'command', 'exec', 'xargs']);
export function program(segment: string[]) {
  let i = 0;
  while (
    i < segment.length &&
    (/^[A-Za-z_][A-Za-z0-9_]*=/.test(segment[i]!) || WRAPPERS.has(segment[i]!))
  ) {
    i++;
  }
  return segment.slice(i);
}

// Git's own options before the subcommand, such as -C <dir> or -c key=value.
function gitVerb(words: string[]) {
  for (let i = 1; i < words.length; i++) {
    const word = words[i]!;
    if (['-C', '-c', '--git-dir', '--work-tree'].includes(word)) i++;
    else if (!word.startsWith('-')) return { verb: word, args: words.slice(i + 1) };
  }
  return { verb: '', args: [] };
}

const SHIPPING_GIT = new Set(['commit', 'merge', 'push', 'rebase', 'cherry-pick', 'revert', 'tag']);
const PUBLISHERS = new Set(['npm', 'pnpm', 'yarn', 'cargo', 'twine', 'gem', 'dotnet', 'docker']);

// Commands that commit, merge, push or publish. Each one asks the user first.
export function shipping(parsed: ParsedShell) {
  return parsed.segments.some((segment) => {
    const words = program(segment);
    const name = words[0]?.split('/').pop() ?? '';
    if (name === 'git') {
      const { verb, args } = gitVerb(words);
      if (verb === 'tag') return args.length > 0 && !args.some((a) => ['-l', '--list'].includes(a));
      if (verb === 'branch') return args.some((a) => ['-d', '-D', '--delete'].includes(a));
      return SHIPPING_GIT.has(verb);
    }
    if (name === 'gh') {
      return (
        (words[1] === 'pr' && ['merge', 'create', 'ready'].includes(words[2] ?? '')) ||
        (words[1] === 'release' && words[2] === 'create')
      );
    }
    if (PUBLISHERS.has(name)) return words.slice(1).some((w) => ['publish', 'push'].includes(w));
    return false;
  });
}

// Programs that change files. On a protected branch they are refused, as are redirects.
const WRITERS = new Set([
  'rm',
  'mv',
  'cp',
  'touch',
  'mkdir',
  'rmdir',
  'tee',
  'chmod',
  'chown',
  'ln',
  'truncate',
  'dd',
  'install',
  'patch',
  'unzip',
  'tar',
]);
const GIT_WRITES = new Set([
  'add',
  'rm',
  'mv',
  'restore',
  'reset',
  'checkout',
  'stash',
  'apply',
  'am',
  'clean',
]);

export function writes(parsed: ParsedShell) {
  if (parsed.redirects) return true;
  return parsed.segments.some((segment) => {
    const words = program(segment);
    const name = words[0]?.split('/').pop() ?? '';
    if (WRITERS.has(name)) return true;
    if (name === 'sed' || name === 'perl') return words.some((w) => /^-[a-zA-Z]*i/.test(w));
    if (name === 'git') {
      const { verb, args } = gitVerb(words);
      // Switching to a branch is how work leaves main; checkout of paths is not.
      if (verb === 'checkout') return args.includes('--') || args.length === 0;
      return GIT_WRITES.has(verb);
    }
    return false;
  });
}
