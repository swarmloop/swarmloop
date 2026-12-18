import 'reflect-metadata';
import { mkdirSync, readFileSync, writeFileSync } from 'fs';
import { mkdtemp } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import type { RunEntity } from '../../history/entities';
import { AttachmentStore } from '../../history/files/attachment-store';
import { RunRepository } from '../../history/runs/run.repository';
import { DocumentRepository } from '../../history/documents/document.repository';
import type { AgentRunInput } from '../../agent/run/runner';
import { PipelineService } from '../../pipeline/pipeline.service';
import { AppConfig } from '../../config/env/env';
import { testEnv } from '../../config/env/env.spec-helpers';
import { FakeScreenCapture } from '../../testing/fakes/fake-screen-capture';
import { git } from '../../testing/git-fixture';
import { gitWorktree } from '../../testing/git-worktree.spec-helpers';
import { storeRun } from '../../testing/store-run.spec-helpers';
import { ARTIFACTS } from '../contract/artifacts';
import { boot, planBlock, result, seed, writeEnv } from './plan.step.spec-helpers';

describe('plan step in a project with screens', () => {
  const MANIFEST = JSON.stringify({
    version: 1,
    image: 'node:22',
    screens: {
      serve: 'npm start',
      url: 'http://localhost:3000',
      pages: [{ name: 'overview', path: '/', sizes: [{ width: 20, height: 10 }] }],
    },
    // These cases are about drawing; the OK of a mockup is proved in approval.spec.ts.
    design: { approval: 'agent' },
  });

  async function planWith(
    manifest: string | null,
    answer: string | string[],
    committedMockup = false,
    failure?: string,
    checked?: string[],
    attached?: string,
    epicLook?: { page: string; picture: string },
  ) {
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-plan-screens-'));
    await writeEnv(root);
    const tree = join(root, 'worktrees', 'PROJ-50', 'billing-api');
    mkdirSync(join(tree, 'design', 'mockups'), { recursive: true });
    if (manifest) {
      // The steps read the committed manifest.
      gitWorktree(tree);
      writeFileSync(join(tree, '.swarmloop.json'), manifest);
      git(tree, ['add', '.swarmloop.json']);
      git(tree, ['-c', 'user.email=a@b.c', '-c', 'user.name=a', 'commit', '-q', '-m', 'manifest']);
    }
    if (committedMockup) writeFileSync(join(tree, 'design', 'mockups', 'overview.html'), '<html></html>');
    const capture = new FakeScreenCapture(new AppConfig(testEnv({ SWARMLOOP_ROOT: root })));
    const agent = jest.fn().mockImplementation(() => {
      // The page renders again once the agent has been told what failed.
      if (agent.mock.calls.length > 1) capture.failWith = null;
      const answers = [answer].flat();
      return Promise.resolve(result(answers[Math.min(agent.mock.calls.length, answers.length) - 1]));
    });
    capture.failWith = failure ?? null;
    const app = await boot(root, agent, undefined, capture);
    try {
      await seed(app, 'PROJ-50', '');
      const seeded = (await app.get(RunRepository).findRun('PROJ-50'))!;
      if (epicLook) await epicOf(app, seeded, epicLook);
      if (checked) await app.get(DocumentRepository).putDocument(seeded, 'check_pages', JSON.stringify(checked));
      if (attached) {
        const file = await app.get(AttachmentStore).stage(attached, Buffer.from('png'));
        await app.get(AttachmentStore).claim('PROJ-50', [file.id]);
      }
      const done = await app.get(PipelineService).step('plan', 'PROJ-50');
      const run = await app.get(RunRepository).findRun('PROJ-50');
      const pages = await app.get(DocumentRepository).latestBody('PROJ-50', 'check_pages');
      return {
        done,
        run,
        capture,
        tree,
        pages: pages === null ? null : (JSON.parse(pages) as string[]),
        calls: agent.mock.calls.map((call) => call[0] as AgentRunInput),
      };
    } finally {
      await app.close();
    }
  }

  it('draws the mockup of the result, names the design files in the prompt and goes on', async () => {
    const mockups = [{ screen: 'overview', change: 'small', html: '<html>Overview</html>' }];
    const planned = await planWith(MANIFEST, planBlock(['draw it - files: dashboard/overview/a.tsx'], { mockups }));
    expect(planned.done.exitCode).toBe(0);
    expect(planned.run?.currentStep).toBe('plan-improve');
    expect(readFileSync(join(planned.tree, 'design/mockups/overview.html'), 'utf8')).toBe('<html>Overview</html>');
    expect(planned.capture.mockupCalls.map((call) => [call.kind, call.round])).toEqual([['mockup', '1']]);
    expect(planned.calls[0].prompt).toContain('Its design rules are in DESIGN.md.');
    expect(planned.calls[0].prompt).toContain('## Screens');
    expect(planned.calls[0].prompt).toContain('- mockups[].html');
  });

  it('tells the agent in the same launch what a page that failed to render logged', async () => {
    const mockups = [{ screen: 'overview', change: 'new', html: '<html></html>' }];
    const answer = planBlock(['draw it - files: dashboard/overview/a.tsx'], { mockups });
    const planned = await planWith(MANIFEST, answer, false, 'font "Plex" did not load');
    expect(planned.calls).toHaveLength(2);
    expect(planned.calls[1].prompt).toContain('font "Plex" did not load');
    expect(planned.run?.currentStep).toBe('plan-improve');
  });

  /** An epic whose plan names the look, with the picture in its attachments; `part` becomes its part. */
  async function epicOf(
    app: Awaited<ReturnType<typeof boot>>,
    part: RunEntity,
    look: { page: string; picture: string },
  ) {
    await seed(app, 'EPIC-50', '');
    const epic = (await app.get(RunRepository).findRun('EPIC-50'))!;
    const plan = { summary: [], plan: ['Do it'], questions: [], approvedLooks: [look] };
    await app.get(DocumentRepository).putDocument(epic, 'plan_result', ARTIFACTS.planResult.format(plan as never));
    const file = await app.get(AttachmentStore).stage('backlogs.png', Buffer.from('png'));
    await app.get(AttachmentStore).claim('EPIC-50', [file.id]);
    part.parentRunId = epic.id;
    await storeRun(app.get(RunRepository), part);
  }

  describe('the checked pages a plan leaves', () => {
    const look = { page: 'overview', picture: '/work/brief/attachments/backlogs.png' };
    const plain = planBlock(['rework it - files: dashboard/overview/a.tsx']);

    it("adds the page of the epic's approved look for a part, though research named none", async () => {
      const planned = await planWith(MANIFEST, plain, false, undefined, undefined, undefined, look);
      expect(planned.pages).toEqual(['overview']);
    });

    it('adds the page of its own approved look to the pages research named', async () => {
      const own = planBlock(['rework it - files: dashboard/overview/a.tsx'], {
        approvedLooks: [{ page: 'overview', picture: '/work/brief/attachments/look.png', scheme: 'light' }],
      });
      const planned = await planWith(MANIFEST, own, false, undefined, ['settings'], 'look.png');
      expect(planned.pages).toEqual(['settings', 'overview']);
    });

    it('writes no checked pages for a run without looks', async () => {
      expect((await planWith(MANIFEST, plain)).pages).toBeNull();
      expect((await planWith(MANIFEST, plain, false, undefined, ['overview'])).pages).toEqual(['overview']);
    });
  });

  describe('a plan that names the approved picture of a page', () => {
    const looking = (page: string, picture: string, mockups: object[] = []) =>
      planBlock(['rework it - files: dashboard/overview/a.tsx'], {
        approvedLooks: [{ page, picture, scheme: 'light' }],
        mockups,
      });

    it('refuses a look that names no attached file, and goes on once the agent names a real one', async () => {
      const answers = [
        looking('overview', '/work/brief/attachments/nope.png'),
        looking('overview', '/work/brief/attachments/look.png'),
      ];
      const planned = await planWith(MANIFEST, answers, false, undefined, undefined, 'look.png');
      expect(planned.calls).toHaveLength(2);
      expect(planned.calls[1].prompt).toContain(
        'approvedLooks: /work/brief/attachments/nope.png is not a file attached to this task or its epic',
      );
      expect(planned.run?.currentStep).toBe('plan-improve');
    });

    it('goes through when it names an attachment of the run, and refuses a mockup of that page', async () => {
      const mockup = { screen: 'overview', change: 'new', html: '<html></html>' };
      const answers = [
        looking('overview', '/work/brief/attachments/look.png', [mockup]),
        looking('overview', '/work/brief/attachments/look.png'),
      ];
      const planned = await planWith(MANIFEST, answers, false, undefined, undefined, 'look.png');
      expect(planned.calls).toHaveLength(2);
      expect(planned.calls[1].prompt).toContain('mockups: overview has an approved picture, which is its mockup');
      expect(planned.run?.currentStep).toBe('plan-improve');
    });
  });

  it('renders the committed mockup of a page the brief asked to check as a reference', async () => {
    const answer = planBlock(['rework it - files: dashboard/overview/a.tsx']);
    const planned = await planWith(MANIFEST, answer, true, undefined, ['overview']);
    expect(planned.capture.mockupCalls.map((call) => [call.kind, call.screen])).toEqual([['reference', 'overview']]);
    expect(planned.capture.mockupCalls[0]?.round).toBe('1');
  });

  it('renders no reference when the brief names no page, although the plan touches a page', async () => {
    const planned = await planWith(MANIFEST, planBlock(['rework it - files: dashboard/overview/a.tsx']), true);
    expect(planned.capture.mockupCalls).toEqual([]);
  });

  it('makes no render and tells nothing of screens in a project without them', async () => {
    const mockups = [{ screen: 'overview', change: 'new', html: '<html></html>' }];
    const planned = await planWith(null, planBlock(['add the field'], { mockups }), true);
    expect(planned.capture.mockupCalls).toEqual([]);
    expect(planned.calls[0].prompt).not.toContain('## Screens');
    expect(planned.calls[0].prompt).not.toContain('mockups');
  });
});
