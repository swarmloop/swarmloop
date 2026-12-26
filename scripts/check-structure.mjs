import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { docSentenceViolations } from './doc-sentences.mjs';
import { folderViolations } from './folder-structure.mjs';
import { rootViolations } from './root-structure.mjs';
import { skillCopyViolations } from './skill-copies.mjs';

const scriptsDir = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(scriptsDir, '..');

function readText(path) {
  const bytes = readFileSync(path);
  return bytes.includes(0) ? null : bytes.toString('utf8');
}

/** The files a forbidInFile entry reads: the file itself, or every listed file under the folder it names. */
function forbiddenIn(root, file, files) {
  if (!existsSync(join(root, file))) {
    return [];
  }
  if (!statSync(join(root, file)).isDirectory()) {
    return [file];
  }
  return files.filter((rel) => rel.startsWith(`${file}/`) && existsSync(join(root, rel)));
}

function gitIgnores(root) {
  return (path) => {
    try {
      execFileSync('git', ['check-ignore', '-q', path], { cwd: root, stdio: 'ignore' });
      return true;
    } catch {
      return false;
    }
  };
}

/** A path that `AGENTS.md` names in backticks must exist in the repository or be ignored by git. */
function agentsPathViolations(root, isIgnored) {
  const file = join(root, 'AGENTS.md');
  if (!existsSync(file)) {
    return [];
  }
  const violations = [];
  readFileSync(file, 'utf8')
    .split('\n')
    .forEach((line, index) => {
      for (const [, token] of line.matchAll(/`([^`]+)`/g)) {
        const isPath = token.includes('/') || /\.\w+$/.test(token);
        if (isPath && !/[* ]/.test(token) && !existsSync(join(root, token)) && !isIgnored(token)) {
          violations.push(`AGENTS.md:${index + 1}: ${token}`);
        }
      }
    });
  return violations;
}

export function findViolations({ root, rules, files, isIgnored = gitIgnores(root) }) {
  const violations = [];
  for (const rel of rules.mustNotExist) {
    if (existsSync(join(root, rel))) {
      violations.push(`${rel}: must not exist`);
    }
  }

  const pattern = new RegExp(rules.forbidPattern.pattern);
  for (const rel of files) {
    if (!existsSync(join(root, rel))) {
      continue;
    }
    if (rules.forbidPattern.exclude.some((prefix) => rel.startsWith(prefix))) {
      continue;
    }
    const text = readText(join(root, rel));
    if (text === null) {
      continue;
    }
    text.split('\n').forEach((line, index) => {
      if (pattern.test(line)) {
        violations.push(`${rel}:${index + 1}: ${line.trim()}`);
      }
    });
  }
  for (const { include, exclude, allowFiles = [], allowLine, pattern: outside } of rules.forbidOutside ?? []) {
    const outsidePattern = new RegExp(outside);
    const excluded = exclude ? new RegExp(exclude) : null;
    const allowed = allowLine ? new RegExp(allowLine) : null;
    const prefixes = [include].flat();
    for (const rel of files) {
      if (
        !prefixes.some((prefix) => rel.startsWith(prefix)) ||
        allowFiles.some((prefix) => rel.startsWith(prefix)) ||
        excluded?.test(rel) ||
        !existsSync(join(root, rel))
      ) {
        continue;
      }
      readText(join(root, rel))
        ?.split('\n')
        .forEach((line, index) => {
          if (outsidePattern.test(line) && !allowed?.test(line)) {
            violations.push(`${rel}:${index + 1}: ${line.trim()}`);
          }
        });
    }
  }
  for (const { file, pattern: forbidden } of rules.forbidInFile ?? []) {
    const forbiddenPattern = new RegExp(forbidden);
    for (const rel of forbiddenIn(root, file, files)) {
      readText(join(root, rel))
        ?.split('\n')
        .forEach((line, index) => {
          if (forbiddenPattern.test(line)) {
            violations.push(`${rel}:${index + 1}: ${line.trim()}`);
          }
        });
    }
  }
  const present = files.filter((rel) => existsSync(join(root, rel)));
  if (rules.folders) {
    violations.push(...folderViolations(present, rules.folders));
  }
  if (rules.root) {
    violations.push(...rootViolations(present, rules.root));
  }
  violations.push(...agentsPathViolations(root, isIgnored));
  violations.push(...docSentenceViolations(root, files));
  violations.push(...skillCopyViolations(root, files));
  return violations;
}

function main() {
  const rules = JSON.parse(readFileSync(join(scriptsDir, 'structure-rules.json'), 'utf8'));
  const files = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], {
    cwd: repoRoot,
    encoding: 'utf8',
  })
    .split('\0')
    .filter(Boolean);
  const violations = findViolations({ root: repoRoot, rules, files });
  for (const violation of violations) {
    console.error(violation);
  }
  if (violations.length > 0) {
    process.exitCode = 1;
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main();
}
