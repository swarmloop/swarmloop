import { chmodSync, mkdirSync, symlinkSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import type { SandboxMount } from '../../../core/files/sandbox-mount';
import { projectRules } from './project-rules';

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
    expect(projectRules(['api', 'web'], mounts, 'codex', false)).toEqual([
      { heading: 'Project rules (web)', body: 'web rules' },
    ]);
  });

  it('gives every repository, the working directory first, when the runtime does not', () => {
    const mounts = [mount('api', 'api rules'), mount('web', 'web rules')];
    expect(projectRules(['api', 'web'], mounts, 'claude', false)).toEqual([
      { heading: 'Project rules (api)', body: 'api rules' },
      { heading: 'Project rules (web)', body: 'web rules' },
    ]);
  });

  it('cuts a file above 32 KiB and says where the full file is', () => {
    const [rule] = projectRules(['api'], [mount('api', 'x'.repeat(40 * 1024))], 'claude', false);
    expect(rule?.body).toBe(
      `${'x'.repeat(32 * 1024)}\nThis file was cut at 32 KiB. The full file is /work/api/AGENTS.md.`,
    );
  });

  it('adds nothing for a missing, empty or unreadable file', () => {
    const unreadable = mount('c', 'secret');
    chmodSync(join(unreadable.hostPath, 'AGENTS.md'), 0o000);
    const mounts = [mount('a'), mount('b', '  \n'), unreadable];
    const readable = process.getuid?.() === 0 ? 1 : 0;
    expect(projectRules(['a', 'b', 'c'], mounts, 'claude', false)).toHaveLength(readable);
  });

  it('adds nothing for an AGENTS.md that is a symlink to a file outside the mount', () => {
    const outside = join(dir, 'outside.txt');
    writeFileSync(outside, 'host secret');
    const linked = mount('a');
    symlinkSync(outside, join(linked.hostPath, 'AGENTS.md'));
    expect(projectRules(['a'], [linked], 'claude', false)).toEqual([]);
  });

  it('gives none to a chat that already received them', () => {
    expect(projectRules(['api'], [mount('api', 'rules')], 'claude', true)).toEqual([]);
  });

  describe('design rules', () => {
    const screens = {
      serve: 'x',
      url: 'http://localhost:1',
      pages: [{ name: 'home', path: '/', sizes: [{ width: 1, height: 1 }], paths: ['web/'] }],
    };

    function withScreens(name: string, extra: object = {}, design = 'colors'): SandboxMount {
      const made = mount(name, 'rules');
      writeFileSync(join(made.hostPath, '.swarmloop.json'), JSON.stringify({ version: 1, image: 'a', ...extra }));
      writeFileSync(join(made.hostPath, 'DESIGN.md'), design);
      return made;
    }

    it('follows AGENTS.md when the project names screens and no files are given', () => {
      const entries = projectRules(['api'], [withScreens('api', { screens })], 'claude', false);
      expect(entries).toEqual([
        { heading: 'Project rules (api)', body: 'rules' },
        { heading: 'Design rules (DESIGN.md)', body: 'colors' },
      ]);
    });

    it('is given when a touched file is in a page path, and not when none is', () => {
      const mounts = [withScreens('api', { screens })];
      expect(projectRules(['api'], mounts, 'claude', false, ['web/a.ts'])).toHaveLength(2);
      expect(projectRules(['api'], mounts, 'claude', false, ['server/a.ts'])).toHaveLength(1);
    });

    it('matches the files of a diff over several repositories, named <repository>/<path>, each to its own repository', () => {
      const mounts = [withScreens('api', { screens }), withScreens('site', { screens })];
      const names = ['api', 'site'];
      const designs = (files: string[]) =>
        projectRules(names, mounts, 'claude', false, files).filter((entry) => entry.heading.startsWith('Design'));
      expect(designs(['site/web/a.ts'])).toHaveLength(1);
      expect(designs(['other/web/a.ts'])).toHaveLength(0);
    });

    it('reads the file the manifest names', () => {
      const made = withScreens('api', { screens, design: { rules: 'ui.md' } });
      writeFileSync(join(made.hostPath, 'ui.md'), 'ui rules');
      expect(projectRules(['api'], [made], 'claude', false)[1]).toEqual({
        heading: 'Design rules (ui.md)',
        body: 'ui rules',
      });
    });

    it('is given for the first repository when the runtime loads AGENTS.md itself', () => {
      expect(projectRules(['api'], [withScreens('api', { screens })], 'codex', false)).toEqual([
        { heading: 'Design rules (DESIGN.md)', body: 'colors' },
      ]);
    });

    it('is absent without screens, with an unreadable manifest, and for a chat that received them', () => {
      expect(projectRules(['api'], [withScreens('api', { design: {} })], 'claude', false)).toHaveLength(1);
      const broken = withScreens('b');
      writeFileSync(join(broken.hostPath, '.swarmloop.json'), '{');
      expect(projectRules(['b'], [broken], 'claude', false)).toHaveLength(1);
      expect(projectRules(['api'], [withScreens('c', { screens })], 'claude', true)).toEqual([]);
    });

    it('adds nothing for a design file in a folder that links outside the mount', () => {
      const outside = join(dir, 'outside');
      mkdirSync(outside);
      writeFileSync(join(outside, 'D.md'), 'host secret');
      const made = withScreens('api', { screens, design: { rules: 'docs/D.md' } });
      symlinkSync(outside, join(made.hostPath, 'docs'));
      expect(projectRules(['api'], [made], 'claude', false)).toHaveLength(1);
    });

    it('cuts a long design file and says where the whole is', () => {
      const long = withScreens('api', { screens }, 'x'.repeat(40 * 1024));
      const entry = projectRules(['api'], [long], 'claude', false)[1];
      expect(entry?.body).toBe(
        `${'x'.repeat(32 * 1024)}\nThis file was cut at 32 KiB. The full file is /work/api/DESIGN.md.`,
      );
    });
  });
});
