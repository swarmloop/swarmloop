import { mkdirSync, mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { AppConfig } from '../../../config/env/env';
import { testEnv } from '../../../config/env/env.spec-helpers';
import { commitFiles } from '../../../git/repo.spec-helpers';
import { formatLearned } from '../../../git/naming/learned-rules';
import type { RunEntity } from '../../../history/entities';
import { git } from '../../../testing/git-fixture';
import { ARTIFACTS } from '../../contract/artifacts';
import { formatRefusal, refusalKey } from '../git-work/git-refusal-answer';
import { RunNames } from './run-names';

const KEY = 'PROJ-7';
const REQUIREMENTS = JSON.stringify({ prompt: 'Ship the field\n', tickets: [{ key: KEY, summary: 'Ship the field' }] });
const TODAY = 'feature/PROJ-7-ship-the-field';
const run = { id: 1, key: KEY, parentRunId: null, taskId: null, title: null } as unknown as RunEntity;
const TITLED_KEY = 'vendor-api';
const TITLED_REQUIREMENTS = JSON.stringify({ prompt: 'Add the export. It writes CSV.\n', tickets: [] });
const titled = { ...run, key: TITLED_KEY, title: 'Export runs as CSV' } as RunEntity;
const TITLED_BEFORE = 'feature/vendor-api-add-the-export-it-writes-csv';

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'run-names-'));
});

afterEach(() => rmSync(dir, { recursive: true, force: true }));

/** A repository whose files are committed: naming reads the commit its worktree stands on. */
function tree(repo: string, files: Record<string, string> = {}, branch = 'main', key = KEY): void {
  const path = join(dir, 'worktrees', key, repo);
  mkdirSync(path, { recursive: true });
  git(path, ['init', '-b', branch]);
  commitFiles(path, { 'README.md': 'x\n', ...files });
}

function names(
  stored: Record<string, string> = {},
  requirements = REQUIREMENTS,
  parent: { key: string } | null = null,
) {
  const bodies: Record<string, string> = { requirements, ...stored };
  const kernel = {
    config: new AppConfig(testEnv({ SWARMLOOP_ROOT: dir })),
    documents: {
      latestBody: async (_key: string, kind: string) => bodies[kind] ?? null,
      latestDocument: async (_key: string, kind: string) =>
        kind in bodies ? { id: Object.keys(bodies).indexOf(kind), body: bodies[kind] } : null,
      bodiesOfKind: async (_runId: number, kind: string) => (kind in bodies ? [bodies[kind]] : []),
      putDocument: async (_run: RunEntity, kind: string, body: string) => {
        bodies[kind] = body;
      },
    },
    runs: { findById: async () => parent },
  };
  return { service: new RunNames(kernel as never), bodies };
}

const manifest = (git: object): Record<string, string> => ({ '.swarmloop.json': JSON.stringify({ version: 1, git }) });
const change = { type: 'fix', scope: 'api', subject: 'Stop the loop' };
const CONVENTIONAL = { '.commitlintrc.json': '{}' };

describe('RunNames.branch', () => {
  it('reads the stored line of a repository', async () => {
    const { service } = names({ branch_names: 'api feature/stored-name\nweb other\n' });
    expect(await service.branch(run, 'api')).toBe('feature/stored-name');
    expect(await service.branch(run, 'web')).toBe('other');
  });

  it('computes the name of a run that stored none', async () => {
    expect(await names().service.branch(run, 'api')).toBe(TODAY);
  });
});

describe('RunNames.store', () => {
  it('stores a name rendered from the format of the repository', async () => {
    tree('api', manifest({ branch: 'work/{ticket}-{slug}' }));
    const { service, bodies } = names();
    await service.store(run, ['api']);
    expect(bodies[ARTIFACTS.branchNames.kind]).toBe('api work/PROJ-7-ship-the-field\n');
  });

  it("stores today's name for a worktree already on it, even with a branch template", async () => {
    tree('api', manifest({ branch: 'work/{slug}' }), TODAY);
    const { service, bodies } = names();
    await service.store(run, ['api']);
    expect(bodies[ARTIFACTS.branchNames.kind]).toBe(`api ${TODAY}\n`);
  });

  it('keeps a line that exists and gives a repository added later the name of its own format', async () => {
    tree('api', manifest({ branch: 'work/{slug}' }));
    tree('web');
    const { service } = names({ branch_names: 'api old-name\n' });
    const lines = await service.store(run, ['api', 'web']);
    expect([...lines]).toEqual([
      ['api', 'old-name'],
      ['web', 'feature/PROJ-7-ship-the-field'],
    ]);
  });

  it('stores the name of its own format for each repository of a run that does not split', async () => {
    tree('api', manifest({ branch: 'work/{slug}' }));
    tree('web');
    const lines = await names().service.store(run, ['api', 'web']);
    expect([...lines.values()]).toEqual(['work/ship-the-field', 'feature/PROJ-7-ship-the-field']);
  });

  it('stores one name from the first repository for every repository of a run that splits', async () => {
    tree('api', manifest({ branch: 'work/{slug}' }));
    tree('web');
    const lines = await names().service.store(run, ['api', 'web'], true);
    expect([...lines.values()]).toEqual(['work/ship-the-field', 'work/ship-the-field']);
  });
});

describe('RunNames.commitMessage', () => {
  it("is today's message when nothing is configured", async () => {
    tree('api');
    expect(await names().service.commitMessage(run, 'api')).toBe('feat(PROJ-7): Ship the field');
  });

  it("names the first commit by the plan's change, not by implement's change after a return", async () => {
    tree('api', CONVENTIONAL);
    const plan = { summary: ['x'], plan: ['one'], change: { type: 'feat', subject: 'Plan subject' } };
    const implemented = { implementation: ['x'], summary: ['y'], change };
    expect(await names({ plan_result: JSON.stringify(plan) }).service.commitMessage(run, 'api')).toBe(
      'feat: Plan subject',
    );
    const both = names({ plan_result: JSON.stringify(plan), implementation_result: JSON.stringify(implemented) });
    expect(await both.service.commitMessage(run, 'api')).toBe('feat: Plan subject');
  });

  it('names the commit by a learned rule that the commit does not hold yet', async () => {
    tree('api', CONVENTIONAL);
    const learned = formatLearned({ rules: { commit: '[{ticket} ]{subject}' }, was: { api: {} } });
    expect(await names({ learned_git_rules: learned }).service.commitMessage(run, 'api')).toBe('PROJ-7 Ship the field');
  });

  it('does not name the commit by a learned rule once the committed value moved on', async () => {
    tree('api', { ...CONVENTIONAL, ...manifest({ commit: '{subject}!' }) });
    const learned = formatLearned({ rules: { commit: '[{ticket} ]{subject}' }, was: { api: {} } });
    expect(await names({ learned_git_rules: learned }).service.commitMessage(run, 'api')).toBe('Ship the field!');
  });

  it('makes a follow-up commit a fix unless implement named a type', async () => {
    tree('api', CONVENTIONAL);
    const plan = { summary: ['x'], plan: ['one'], change: { type: 'feat', subject: 'Plan subject' } };
    const planned = names({ plan_result: JSON.stringify(plan), pipeline_ref: 'ref\n' }).service;
    expect(await planned.commitMessage(run, 'api')).toBe('fix: Plan subject');
    const implemented = { implementation: ['x'], summary: ['y'], change: { type: 'feat', subject: 'Own' } };
    const named = names({ implementation_result: JSON.stringify(implemented), pipeline_ref: 'ref\n' }).service;
    expect(await named.commitMessage(run, 'api')).toBe('feat: Own');
    const both = names({
      plan_result: JSON.stringify(plan),
      implementation_result: JSON.stringify({ implementation: ['x'], summary: ['y'], change }),
      pipeline_ref: 'ref\n',
    }).service;
    expect(await both.commitMessage(run, 'api')).toBe('fix(api): Stop the loop');
  });

  it('names a commit after the push by the plan when implement named no change, with the plan’s type as a fix', async () => {
    tree('api', CONVENTIONAL);
    const plan = { summary: ['x'], plan: ['one'], change: { type: 'feat', subject: 'Plan subject' } };
    expect(
      await names({ plan_result: JSON.stringify(plan), pipeline_ref: 'ref\n' }).service.commitMessage(run, 'api'),
    ).toBe('fix: Plan subject');
  });
});

describe('RunNames.squashMessageOf and RunNames.partMessageOf', () => {
  const plan = { summary: ['x'], plan: ['one'], change: { type: 'feat', subject: 'Plan subject' } };
  const implemented = { implementation: ['x'], summary: ['y'], change };
  const stored = { plan_result: JSON.stringify(plan), implementation_result: JSON.stringify(implemented) };
  const pushed = { ...stored, pipeline_ref: 'ref\n' };

  it("names a rebase after the push by the plan's change, which is not forced to a fix", async () => {
    tree('api', CONVENTIONAL);
    const message = await names(pushed).service.squashMessageOf(run, ['api']);
    expect(message('api')).toBe('feat: Plan subject');
  });

  it('names a rebase with no change anywhere after the push as a fix of the title', async () => {
    tree('api', CONVENTIONAL);
    const message = await names({ pipeline_ref: 'ref\n' }).service.squashMessageOf(run, ['api']);
    expect(message('api')).toBe('fix: Ship the field');
  });

  it("names an epic's own edits by implement's change, before and after the push", async () => {
    tree('api', CONVENTIONAL);
    const before = await names(stored).service.partMessageOf(run, ['api']);
    expect(before('api')).toBe('fix(api): Stop the loop');
    const after = await names(pushed).service.partMessageOf(run, ['api']);
    expect(after('api')).toBe('fix(api): Stop the loop');
  });

  it('gives each repository its own format, from one change', async () => {
    tree('api', CONVENTIONAL);
    tree('web', manifest({ commit: '[{ticket} ]{subject}' }));
    const message = await names(stored).service.squashMessageOf(run, ['api', 'web']);
    expect(message('api')).toBe('feat: Plan subject');
    expect(message('web')).toBe('PROJ-7 Plan subject');
  });
});

describe('RunNames.title', () => {
  it('is the summary without a format, and the template of the manifest with one', async () => {
    tree('api');
    tree('web', manifest({ title: '[{ticket} ]{subject}' }));
    expect(await names().service.title(run, 'api')).toBe('Ship the field');
    expect(await names().service.title(run, 'web')).toBe('PROJ-7 Ship the field');
  });
});

describe('RunNames.rename', () => {
  it('changes the stored line of one repository', async () => {
    const { service, bodies } = names({ branch_names: 'api one\nweb two\n' });
    await service.rename(run, 'api', 'new-name');
    expect(bodies[ARTIFACTS.branchNames.kind]).toBe('api new-name\nweb two\n');
  });

  it('changes every line of the shared name of a split run', async () => {
    const { service, bodies } = names({ branch_names: 'api shared\nweb shared\n' });
    await service.rename(run, 'api', 'new-name');
    expect(bodies[ARTIFACTS.branchNames.kind]).toBe('api new-name\nweb new-name\n');
  });

  it('changes the shared line of a repository listed before the renamed one', async () => {
    const { service, bodies } = names({ branch_names: 'legacy shared\napi shared\n' });
    await service.rename(run, 'api', 'new-name');
    expect(bodies[ARTIFACTS.branchNames.kind]).toBe('legacy new-name\napi new-name\n');
  });
});

describe('RunNames after a host refusal', () => {
  it("uses the answer's change over implement's and the plan's, and renders a branch again", async () => {
    tree('api', { ...CONVENTIONAL, ...manifest({ branch: '{type}/{slug}' }) });
    const implemented = { implementation: ['x'], summary: ['y'], change };
    const answer = { change: { type: 'chore' as const, subject: 'Allowed subject' } };
    const { service } = names({
      implementation_result: JSON.stringify(implemented),
      git_refusal: formatRefusal(refusalKey('api', 'commit'), answer),
    });
    expect(await service.commitMessage(run, 'api')).toBe('chore: Allowed subject');
    expect(await service.renderedBranch(run, 'api')).toBe('chore/allowed-subject');
  });

  it("names a title by the answer over the plan's change", async () => {
    tree('api');
    const plan = { summary: ['x'], plan: ['one'], change: { type: 'feat', subject: 'Plan subject' } };
    const answer = { change: { type: 'chore' as const, subject: 'Allowed subject' } };
    const { service } = names({
      plan_result: JSON.stringify(plan),
      git_refusal: formatRefusal(refusalKey('api', 'title'), answer),
    });
    expect(await service.title(run, 'api')).toBe('Allowed subject');
  });
});

describe('RunNames of a run with a title and no ticket', () => {
  const ofTitled = (stored: Record<string, string> = {}) => names(stored, TITLED_REQUIREMENTS);

  it('names its commit and pull request by the title', async () => {
    tree('api', {}, 'main', TITLED_KEY);
    tree('web', manifest({ title: '[{ticket} ]{subject}' }), 'main', TITLED_KEY);
    expect(await ofTitled().service.commitMessage(titled, 'api')).toBe('feat(vendor-api): Export runs as CSV');
    expect(await ofTitled().service.title(titled, 'api')).toBe('Export runs as CSV');
    expect(await ofTitled().service.title(titled, 'web')).toBe('Export runs as CSV');
  });

  it('stores a branch named by the title', async () => {
    tree('api', {}, 'main', TITLED_KEY);
    const { service, bodies } = ofTitled();
    await service.store(titled, ['api']);
    expect(bodies[ARTIFACTS.branchNames.kind]).toBe('api feature/vendor-api-export-runs-as-csv\n');
  });

  it('keeps a worktree already on the name it had before titles', async () => {
    tree('api', manifest({ branch: 'work/{slug}' }), TITLED_BEFORE, TITLED_KEY);
    const { service, bodies } = ofTitled();
    await service.store(titled, ['api']);
    expect(bodies[ARTIFACTS.branchNames.kind]).toBe(`api ${TITLED_BEFORE}\n`);
  });

  it('stores the title’s branch when the prompt’s first line holds nothing a branch name keeps', async () => {
    tree('api', {}, 'main', TITLED_KEY);
    const { service, bodies } = names({}, JSON.stringify({ prompt: '```\ncode\n```', tickets: [] }));
    await service.store(titled, ['api']);
    expect(bodies[ARTIFACTS.branchNames.kind]).toBe('api feature/vendor-api-export-runs-as-csv\n');
  });

  it('reads its stored branch, and the name it had before titles when none is stored', async () => {
    expect(await ofTitled({ branch_names: 'api feature/stored\n' }).service.branch(titled, 'api')).toBe(
      'feature/stored',
    );
    expect(await ofTitled().service.branch(titled, 'api')).toBe(TITLED_BEFORE);
  });

  it('names a run with a ticket by the ticket, and a run with neither by its prompt', async () => {
    tree('api');
    const ticketed = { ...run, title: 'Some other title' } as RunEntity;
    expect(await names().service.commitMessage(ticketed, 'api')).toBe('feat(PROJ-7): Ship the field');
    expect(await names().service.title(ticketed, 'api')).toBe('Ship the field');
    const untitled = { ...titled, title: null } as RunEntity;
    tree('api', {}, 'main', TITLED_KEY);
    expect(await ofTitled().service.title(untitled, 'api')).toBe('Add the export. It writes CSV.');
  });
});

describe('RunNames of a run with a change', () => {
  const UKRAINIAN = JSON.stringify({ prompt: 'Додай експорт у CSV\n', tickets: [] });
  const ukrainian = { ...run, key: 'vendor-api', title: 'Експорт запусків у CSV' } as RunEntity;
  const planned = {
    plan_result: JSON.stringify({
      summary: ['x'],
      plan: ['one'],
      change: { type: 'feat', scope: 'export', subject: ' Export runs as CSV ' },
    }),
  };

  it('names the branch, the commit and the title by the subject, not by the title in the person’s language', async () => {
    tree('api', {}, 'main', 'vendor-api');
    tree('web', manifest({ title: '[{ticket} ]{subject}' }), 'main', 'vendor-api');
    const { service, bodies } = names(planned, UKRAINIAN);
    await service.store(ukrainian, ['api']);
    expect(bodies[ARTIFACTS.branchNames.kind]).toBe('api feature/vendor-api-export-runs-as-csv\n');
    expect(await service.commitMessage(ukrainian, 'api')).toBe('feat(vendor-api): Export runs as CSV');
    expect(await service.title(ukrainian, 'api')).toBe('Export runs as CSV');
    expect(await service.title(ukrainian, 'web')).toBe('Export runs as CSV');
  });

  it('names a run by the subject over the summary of its ticket', async () => {
    tree('api');
    expect(await names(planned).service.title(run, 'api')).toBe('Export runs as CSV');
  });

  it('names a subtask by the change its parent’s plan gave its task', async () => {
    tree('api', {}, 'main', 'vendor-api');
    const task = {
      id: 'a',
      title: 'Add it',
      files: ['a.ts'],
      proof: 'a.spec.ts',
      description: 'Adds it.',
      change: { type: 'feat', subject: 'Add the export' },
    };
    const stored = { plan_result: JSON.stringify({ summary: [], tasks: [task] }) };
    const child = { ...ukrainian, parentRunId: 1, taskId: 'a' } as RunEntity;
    const { service } = names(stored, UKRAINIAN, { key: 'parent' });
    expect(await service.title(child, 'api')).toBe('Add the export');
  });

  it("names a part by its own plan over its parent's task, and the parent's task over its own implement", async () => {
    tree('api');
    const task = {
      id: 'a',
      title: 'Add it',
      files: ['a.ts'],
      proof: 'a.spec.ts',
      description: 'Adds it.',
      change: { type: 'feat', subject: 'Parent task' },
    };
    const child = { ...run, parentRunId: 1, taskId: 'a' } as RunEntity;
    const own = {
      plan_result: JSON.stringify({ summary: [], change: { type: 'feat', subject: 'Own plan' }, tasks: [task] }),
    };
    expect(await names(own, REQUIREMENTS, { key: 'parent' }).service.title(child, 'api')).toBe('Own plan');
    const implemented = { implementation: ['x'], summary: ['y'], change };
    const parented = {
      plan_result: JSON.stringify({ summary: [], tasks: [task] }),
      implementation_result: JSON.stringify(implemented),
    };
    expect(await names(parented, REQUIREMENTS, { key: 'parent' }).service.title(child, 'api')).toBe('Parent task');
  });

  it("names the title by the plan's change over implement's, and by implement's when the plan gave none", async () => {
    tree('api');
    const implemented = { implementation: ['x'], summary: ['y'], change };
    const withPlan = names({ ...planned, implementation_result: JSON.stringify(implemented) }).service;
    expect(await withPlan.title(run, 'api')).toBe('Export runs as CSV');
    const noChange = { plan_result: JSON.stringify({ summary: ['x'], plan: ['one'] }) };
    const withoutPlan = names({ ...noChange, implementation_result: JSON.stringify(implemented) }).service;
    expect(await withoutPlan.title(run, 'api')).toBe('Stop the loop');
  });

  it("names a split run's merge title by the run's change, in the repository's own format", async () => {
    tree('api', manifest({ title: '{type}: {subject}' }));
    tree('web');
    const implemented = { implementation: ['x'], summary: ['y'], change };
    const { service } = names({ ...planned, implementation_result: JSON.stringify(implemented) });
    expect(await service.taskTitle(run, 'api', 'Add it')).toBe('feat: Export runs as CSV');
    expect(await service.taskTitle(run, 'web', 'Add it')).toBeNull();
  });

  it("stores a branch named by implement's change, as before, when the plan's is stored too", async () => {
    tree('api', manifest({ branch: '{type}/{slug}' }));
    const implemented = { implementation: ['x'], summary: ['y'], change };
    const { service, bodies } = names({ ...planned, implementation_result: JSON.stringify(implemented) });
    await service.store(run, ['api']);
    expect(bodies[ARTIFACTS.branchNames.kind]).toBe('api fix/stop-the-loop\n');
  });

  it('names the run by a plan-improve result stored after the plan', async () => {
    tree('api');
    const improved = { summary: ['x'], plan: ['one'], change: { type: 'fix', subject: 'Changed plan' } };
    const { service } = names({ ...planned, plan_improve_result: JSON.stringify(improved) });
    expect(await service.title(run, 'api')).toBe('Changed plan');
  });
});
