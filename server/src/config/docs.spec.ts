import { existsSync, readdirSync, readFileSync } from 'fs';
import { join } from 'path';
import { headingIds, linkProblems, settingsTableProblems, type DocFiles } from './docs.spec-helpers';
import { shippedDefaults } from './env/env.schema.spec-helpers';
import { resolveRepoRoot } from './env/repo-root';

const root = resolveRepoRoot(undefined, __dirname);
const disk: DocFiles = {
  exists: (path) => existsSync(join(root, path)),
  read: (path) => readFileSync(join(root, path), 'utf8'),
};

function memory(files: Record<string, string>): DocFiles {
  return {
    exists: (path) => path in files || Object.keys(files).some((name) => name.startsWith(path.replace(/\/?$/, '/'))),
    read: (path) => files[path],
  };
}

const pages = [
  'README.md',
  'CONTRIBUTING.md',
  'CHANGELOG.md',
  ...readdirSync(join(root, 'docs'))
    .filter((name) => name.endsWith('.md'))
    .map((name) => `docs/${name}`),
];

describe('the documentation matches the code', () => {
  it('has every setting of defaults.env, with its default, in the settings table and no other', () => {
    const text = disk.read('docs/configuration.md');
    expect(settingsTableProblems(shippedDefaults(), 'docs/configuration.md', text)).toEqual([]);
  });

  it.each(pages)('resolves every relative link of %s', (page) => {
    expect(linkProblems(page, disk.read(page), disk)).toEqual([]);
  });
});

describe('settingsTableProblems', () => {
  const header = '| Setting | Default | What it does |\n| --- | --- | --- |\n';
  const defaults = { LIMIT: '10', CAP: '' };

  it('accepts a table that has every name with its default, and empty for an empty default', () => {
    const table = `${header}| **Group** | | |\n| \`LIMIT\` | \`10\` | a limit |\n| \`CAP\` | empty: no cap | a cap |\n`;
    expect(settingsTableProblems(defaults, 'docs/configuration.md', table)).toEqual([]);
  });

  it('names a setting of defaults.env that has no row', () => {
    const table = `${header}| \`LIMIT\` | \`10\` | a limit |\n`;
    expect(settingsTableProblems(defaults, 'docs/configuration.md', table)).toEqual([
      'docs/configuration.md:3: CAP has no row in the settings table',
    ]);
  });

  it('names a row whose default is not the one of defaults.env', () => {
    const table = `${header}| \`LIMIT\` | \`20\` | a limit |\n| \`CAP\` | \`5\` | a cap |\n`;
    expect(settingsTableProblems(defaults, 'docs/configuration.md', table)).toEqual([
      'docs/configuration.md:3: LIMIT has the default `20` but defaults.env has `10`',
      'docs/configuration.md:4: CAP has the default `5` but defaults.env has empty',
    ]);
  });

  it('names a row for a setting that defaults.env lacks', () => {
    const table = `${header}| \`LIMIT\` | \`10\` | a limit |\n| \`CAP\` | empty | a cap |\n| \`GONE\` | \`1\` | removed |\n`;
    expect(settingsTableProblems(defaults, 'docs/configuration.md', table)).toEqual([
      'docs/configuration.md:5: GONE is not a setting of defaults.env',
    ]);
  });
});

describe('headingIds', () => {
  it('forms ids as GitHub does', () => {
    const text = [
      '# Part 2. Map of the code',
      '## 1.3 The flow',
      '## 🚀 Quick start',
      "## A project's environment and `.swarmloop.json`",
      '## [Link text](x.md) here',
      '## Same',
      '## Same',
      '```',
      '# not a heading',
      '```',
    ].join('\n');
    expect(headingIds(text)).toEqual([
      'part-2-map-of-the-code',
      '13-the-flow',
      '-quick-start',
      'a-projects-environment-and-swarmloopjson',
      'link-text-here',
      'same',
      'same-1',
    ]);
  });
});

describe('linkProblems', () => {
  const files = memory({
    'README.md': '',
    'ARCHITECTURE.md': '# Part 2. Map of the code\n\n## 1.3 The flow\n',
    'architecture/epics.md': '# Epics\n',
    'docs/page.md': '# Page\n',
  });

  it('accepts links to files, folders and headings, and ignores addresses, code and code blocks', () => {
    const text = [
      '# Page',
      '[a](../README.md) [b](../ARCHITECTURE.md#13-the-flow) [c](../architecture/epics.md#epics) [d](#page)',
      '[e](https://example.com/x) [f](mailto:a@b.c) [g](../architecture/) ![i](../README.md "a title")',
      '`[h](missing.md)`',
      '```',
      '[j](missing.md)',
      '```',
    ].join('\n');
    expect(linkProblems('docs/page.md', text, files)).toEqual([]);
  });

  it('names a link to a missing file with its line', () => {
    expect(linkProblems('README.md', 'one\n[x](docs/missing.md)', files)).toEqual([
      'README.md:2: link to docs/missing.md points to no file',
    ]);
  });

  it('names an anchor that names no heading of ARCHITECTURE.md', () => {
    expect(linkProblems('docs/page.md', '[x](../ARCHITECTURE.md#14-nothing)', files)).toEqual([
      'docs/page.md:1: link to ../ARCHITECTURE.md#14-nothing names no heading of ARCHITECTURE.md',
    ]);
  });

  it('names an anchor that names no heading of a file under architecture/', () => {
    expect(linkProblems('docs/page.md', '[x](../architecture/epics.md#subtasks)', files)).toEqual([
      'docs/page.md:1: link to ../architecture/epics.md#subtasks names no heading of architecture/epics.md',
    ]);
  });

  it('names an anchor that names no heading of its own file', () => {
    expect(linkProblems('docs/page.md', '# Page\n[x](#other)', files)).toEqual([
      'docs/page.md:2: link to #other names no heading of docs/page.md',
    ]);
  });
});
