import {
  chmodSync,
  closeSync,
  constants,
  fchmodSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from 'fs';
import { dirname, join, resolve } from 'path';

/** The skills folder that skill-prompt.ts reads: the repository's `skills/` in dev and test, `/app/skills` in the image. */
export const SKILLS_DIR = join(__dirname, '../../../../skills');

/**
 * The source file of the brief `skills/<name>`: the environment contract `docs/project-environment.md` beside the skills
 * folder for `project-environment.md`, else the skill file of that name under the skills folder.
 */
export function skillBriefSource(name: string, skillsDir = SKILLS_DIR): string {
  return name === 'project-environment.md'
    ? join(skillsDir, '..', 'docs', 'project-environment.md')
    : join(skillsDir, name);
}

/**
 * Copies every skill file except SKILL.md to `<briefsDir>/skills/<relative path>`, over any earlier copy, and the
 * environment contract to `<briefsDir>/skills/project-environment.md`.
 */
export function copySkillBriefs(skillsDir: string, briefsDir: string): void {
  const target = join(briefsDir, 'skills');
  copyTree(skillsDir, target, resolve(dirname(briefsDir)));
  copyFile(skillBriefSource('project-environment.md', skillsDir), join(target, 'project-environment.md'));
}

function copyTree(source: string, target: string, stateDir: string): void {
  assertNoSymlinks(stateDir, resolve(target));
  mkdirSync(target, { recursive: true });
  chmodSync(target, 0o755);
  for (const entry of readdirSync(source, { withFileTypes: true })) {
    const from = join(source, entry.name);
    const to = join(target, entry.name);
    if (entry.isDirectory()) {
      copyTree(from, to, stateDir);
    } else if (entry.name !== 'SKILL.md') {
      copyFile(from, to);
    }
  }
}

/** Writes the content of `from` to `to` with mode 0644, never through a symbolic link planted at `to`. */
function copyFile(from: string, to: string): void {
  const file = openSync(to, constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC | constants.O_NOFOLLOW);
  try {
    writeFileSync(file, readFileSync(from));
    fchmodSync(file, 0o644);
  } finally {
    closeSync(file);
  }
}

/** A later launch must not follow a path planted in the agent's state directory: it checks that folder and every level below it, never the folders above. */
function assertNoSymlinks(stateDir: string, path: string): void {
  if (path !== stateDir) {
    assertNoSymlinks(stateDir, dirname(path));
  }
  if (lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink()) {
    throw new Error('Skill brief destination is a symbolic link');
  }
}
