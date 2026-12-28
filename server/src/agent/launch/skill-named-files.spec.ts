import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'fs';
import { tmpdir } from 'os';
import { join, relative } from 'path';
import { skillFileReads } from '../../steps/shared/requirement-reads/outside-reads';
import { copySkillBriefs, SKILLS_DIR } from './skill-briefs';

const REPO = join(SKILLS_DIR, '..');
const BRIEF_SKILLS = '/work/brief/skills';
/**
 * A swarmloop path the agents of another project cannot open, named with a slash and optionally relative (`./`, `../`);
 * a bare project name has none.
 */
const REPO_PATH =
  /(?<![\w./-])((?:\.{1,2}\/)*(?:architecture|docs|server|dashboard|scripts|docker)\/[A-Za-z0-9_./-]*)/g;
const RELATIVE_PREFIX = /^(\.{1,2}\/)+/;

function filesUnder(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    return entry.isDirectory() ? filesUnder(path) : [path];
  });
}

function isFile(path: string): boolean {
  return existsSync(path) && statSync(path).isFile();
}

/**
 * What a skill text gets wrong: each file of this repository it names that exists, and each brief path it names that
 * is not among the `copied` paths the agents get. A folder name is not a file, so `architecture/` passes.
 */
function namedFileFindings(text: string, copied: ReadonlySet<string>): string[] {
  const repoFiles = [...text.matchAll(REPO_PATH)]
    .map((match) => match[0].replace(/\.+$/, ''))
    .filter((path) => isFile(join(REPO, path.replace(RELATIVE_PREFIX, ''))));
  const uncopied = skillFileReads(text)
    .map((read) => read.path)
    .filter((path) => !copied.has(path));
  return [...new Set([...repoFiles, ...uncopied])];
}

/** The brief paths the agents get: every file `copySkillBriefs` writes, named under `/work/brief/skills`. */
function copiedBriefPaths(): Set<string> {
  const root = mkdtempSync(join(tmpdir(), 'named-files-'));
  try {
    const briefs = join(root, 'briefs');
    copySkillBriefs(SKILLS_DIR, briefs);
    return new Set(
      filesUnder(join(briefs, 'skills')).map((file) => `${BRIEF_SKILLS}/${relative(join(briefs, 'skills'), file)}`),
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

describe('the files a skill names', () => {
  it('names only files of this repository and brief paths that the agents get, in every skill', () => {
    const copied = copiedBriefPaths();
    const findings = filesUnder(SKILLS_DIR)
      .filter((file) => file.endsWith('.md'))
      .flatMap((file) =>
        namedFileFindings(readFileSync(file, 'utf8'), copied).map((path) => `${relative(SKILLS_DIR, file)}: ${path}`),
      );
    expect(findings).toEqual([]);
  });

  it('reports an old pointer to a file of this repository, and a brief path no agent gets', () => {
    const copied = copiedBriefPaths();
    expect(
      namedFileFindings('Check it as `architecture/checks-and-the-project-environment.md` decides.', copied),
    ).toEqual(['architecture/checks-and-the-project-environment.md']);
    expect(
      namedFileFindings(
        'Open `../../architecture/checks-and-the-project-environment.md` or `./docs/project-environment.md`.',
        copied,
      ),
    ).toEqual(['../../architecture/checks-and-the-project-environment.md', './docs/project-environment.md']);
    expect(namedFileFindings(`Read ${BRIEF_SKILLS}/missing/note.md.`, copied)).toEqual([
      `${BRIEF_SKILLS}/missing/note.md`,
    ]);
  });

  it('passes the project names that are not files of this repository, and the folder names', () => {
    const copied = copiedBriefPaths();
    expect(namedFileFindings('Update ARCHITECTURE.md, docs/PARITY.md and the `architecture/` folder.', copied)).toEqual(
      [],
    );
  });

  it('passes the environment contract, which every agent gets as a brief file', () => {
    const copied = copiedBriefPaths();
    expect(namedFileFindings(`Read ${BRIEF_SKILLS}/project-environment.md first.`, copied)).toEqual([]);
  });
});
