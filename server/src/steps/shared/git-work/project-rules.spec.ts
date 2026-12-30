import { chmodSync, mkdirSync, symlinkSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import type { SandboxMount } from '../../../core/files/sandbox-mount';
import { git } from '../../../testing/git-fixture';
import { designRulesOf, projectRules, skillInstructionsFor } from './project-rules';
import { skillInstructions } from '../prompts/skill-prompt';

let dir = '';

function mount(name: string, rules?: string): SandboxMount {
  const hostPath = join(dir, name);
  mkdirSync(hostPath, { recursive: true });
  if (rules !== undefined) {
    writeFileSync(join(hostPath, 'AGENTS.md'), rules);
  }
  return { hostPath, containerPath: `/work/${name}` };
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'swarmloop-rules-'));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe('projectRules', () => {
  it('leaves out the working directory when the runtime loads AGENTS.md itself', () => {
    const mounts = [mount('api', 'api rules'), mount('web', 'web rules')];
    expect(projectRules(['api', 'web'], mounts, 'codex')).toEqual([
      { heading: 'Project rules (web)', body: 'web rules' },
    ]);
  });

  it('gives every repository, the working directory first, when the runtime does not', () => {
    const mounts = [mount('api', 'api rules'), mount('web', 'web rules')];
    expect(projectRules(['api', 'web'], mounts, 'claude')).toEqual([
      { heading: 'Project rules (api)', body: 'api rules' },
      { heading: 'Project rules (web)', body: 'web rules' },
    ]);
  });

  it('cuts a file above 32 KiB and says where the full file is', () => {
    const [rule] = projectRules(['api'], [mount('api', 'x'.repeat(40 * 1024))], 'claude');
    expect(rule?.body).toBe(
      `${'x'.repeat(32 * 1024)}\nThis file was cut at 32 KiB. The full file is /work/api/AGENTS.md.`,
    );
  });

  it('adds nothing for a missing, empty or unreadable file', () => {
    const unreadable = mount('c', 'secret');
    chmodSync(join(unreadable.hostPath, 'AGENTS.md'), 0o000);
    const mounts = [mount('a'), mount('b', '  \n'), unreadable];
    const readable = process.getuid?.() === 0 ? 1 : 0;
    expect(projectRules(['a', 'b', 'c'], mounts, 'claude')).toHaveLength(readable);
  });

  it('adds nothing for an AGENTS.md that is a symlink to a file outside the mount', () => {
    const outside = join(dir, 'outside.txt');
    writeFileSync(outside, 'host secret');
    const linked = mount('a');
    symlinkSync(outside, join(linked.hostPath, 'AGENTS.md'));
    expect(projectRules(['a'], [linked], 'claude')).toEqual([]);
  });

  it('gives the rules on every call, with nothing to say a chat received them', () => {
    expect(projectRules(['api'], [mount('api', 'rules')], 'claude')).toEqual([
      { heading: 'Project rules (api)', body: 'rules' },
    ]);
  });

  describe('design rules', () => {
    const screens = {
      serve: 'x',
      url: 'http://localhost:1',
      pages: [{ name: 'home', path: '/', sizes: [{ width: 1, height: 1 }] }],
    };

    /** A repository whose committed manifest is `manifest`, with a design file in its worktree. */
    function withScreens(name: string, extra: object | string = {}, design = 'colors'): SandboxMount {
      const made = mount(name, 'rules');
      const manifest = typeof extra === 'string' ? extra : JSON.stringify({ version: 1, image: 'a', ...extra });
      writeFileSync(join(made.hostPath, '.swarmloop.json'), manifest);
      writeFileSync(join(made.hostPath, 'DESIGN.md'), design);
      git(made.hostPath, ['init', '-b', 'main']);
      git(made.hostPath, ['add', '.swarmloop.json']);
      git(made.hostPath, ['-c', 'user.email=a@b.c', '-c', 'user.name=a', 'commit', '-m', 'manifest']);
      return made;
    }

    const rulesOf = async (names: string[], mounts: SandboxMount[], runtime: string, pages?: string[]) =>
      projectRules(names, mounts, runtime, await designRulesOf(mounts, pages));

    it('follows AGENTS.md when the project names screens and no pages are given', async () => {
      const entries = await rulesOf(['api'], [withScreens('api', { screens })], 'claude');
      expect(entries).toEqual([
        { heading: 'Project rules (api)', body: 'rules' },
        { heading: 'Design rules (DESIGN.md)', body: 'colors' },
      ]);
    });

    it('is given when a recorded page is a page of the repository, and not with none or another name', async () => {
      const mounts = [withScreens('api', { screens })];
      expect(await rulesOf(['api'], mounts, 'claude', ['home'])).toHaveLength(2);
      expect(await rulesOf(['api'], mounts, 'claude', [])).toHaveLength(1);
      expect(await rulesOf(['api'], mounts, 'claude', ['billing'])).toHaveLength(1);
    });

    it('goes to the repository whose pages are recorded, over several repositories', async () => {
      const other = { ...screens, pages: [{ ...screens.pages[0], name: 'site' }] };
      const mounts = [withScreens('api', { screens }), withScreens('site', { screens: other })];
      const designs = async (pages: string[]) =>
        (await rulesOf(['api', 'site'], mounts, 'claude', pages)).filter((entry) => entry.heading.startsWith('Design'));
      expect(await designs(['site'])).toHaveLength(1);
      expect(await designs(['home', 'site'])).toHaveLength(2);
      expect(await designs(['other'])).toHaveLength(0);
    });

    it('reads the file the manifest names', async () => {
      const made = withScreens('api', { screens, design: { rules: 'ui.md' } });
      writeFileSync(join(made.hostPath, 'ui.md'), 'ui rules');
      expect((await rulesOf(['api'], [made], 'claude'))[1]).toEqual({
        heading: 'Design rules (ui.md)',
        body: 'ui rules',
      });
    });

    it('is given for the first repository when the runtime loads AGENTS.md itself', async () => {
      expect(await rulesOf(['api'], [withScreens('api', { screens })], 'codex')).toEqual([
        { heading: 'Design rules (DESIGN.md)', body: 'colors' },
      ]);
    });

    it('is absent without screens and with an unreadable manifest', async () => {
      expect(await rulesOf(['api'], [withScreens('api', { design: {} })], 'claude')).toHaveLength(1);
      expect(await rulesOf(['b'], [withScreens('b', '{')], 'claude')).toHaveLength(1);
    });

    it('takes the screens and the design rules from the tree under test, not only from the committed manifest', async () => {
      const made = withScreens('api', { image: 'a' });
      writeFileSync(join(made.hostPath, '.swarmloop.json'), JSON.stringify({ version: 1, image: 'a', screens }));
      const entries = await rulesOf(['api'], [made], 'claude');
      expect(entries).toHaveLength(2);
      expect(entries[1]).toEqual({ heading: 'Design rules (DESIGN.md)', body: 'colors' });
    });

    it('adds nothing for a design file in a folder that links outside the mount', async () => {
      const outside = join(dir, 'outside');
      mkdirSync(outside);
      writeFileSync(join(outside, 'D.md'), 'host secret');
      const made = withScreens('api', { screens, design: { rules: 'docs/D.md' } });
      symlinkSync(outside, join(made.hostPath, 'docs'));
      expect(await rulesOf(['api'], [made], 'claude')).toHaveLength(1);
    });

    it('cuts a long design file and says where the whole is', async () => {
      const long = withScreens('api', { screens }, 'x'.repeat(40 * 1024));
      const entry = (await rulesOf(['api'], [long], 'claude'))[1];
      expect(entry?.body).toBe(
        `${'x'.repeat(32 * 1024)}\nThis file was cut at 32 KiB. The full file is /work/api/DESIGN.md.`,
      );
    });
  });
});

describe('skillInstructionsFor', () => {
  it('is the skill and the rules of the runtime that runs the launch', () => {
    const instructionsFor = skillInstructionsFor('research', ['api'], [mount('api', 'rules')], []);
    expect(instructionsFor('claude')).toBe(
      skillInstructions('research', { rules: [{ heading: 'Project rules (api)', body: 'rules' }] }),
    );
    // Codex loads the AGENTS.md of its working directory itself.
    expect(instructionsFor('codex')).toBe(skillInstructions('research'));
  });
});
