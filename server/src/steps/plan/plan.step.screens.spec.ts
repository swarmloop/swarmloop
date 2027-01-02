import 'reflect-metadata';
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'fs';
import { mkdtemp } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import type { RunEntity } from '../../history/entities';
import { AttachmentStore } from '../../history/files/attachment-store';
import { attachmentsDir, imagesDir } from '../../history/files/run-paths';
import { RunRepository } from '../../history/runs/run.repository';
import { DocumentRepository } from '../../history/documents/document.repository';
import { PlanChatStore } from '../../history/backlog/plan-chat.store';
import type { AgentRunInput } from '../../agent/run/runner';
import { PipelineService } from '../../pipeline/pipeline.service';
import { AppConfig } from '../../config/env/env';
import { testEnv } from '../../config/env/env.spec-helpers';
import { FakeScreenCapture } from '../../testing/fakes/fake-screen-capture';
import { git } from '../../testing/git-fixture';
import { gitWorktree } from '../../testing/git-worktree.spec-helpers';
import { storeRun } from '../../testing/store-run.spec-helpers';
import { ARTIFACTS } from '../contract/artifacts';
import { withPlan } from './record';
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
    // These cases are about drawing; the OK of a picture is proved in approval.spec.ts and picture-approval.e2e.spec.ts.
    design: { approval: 'agent' },
  });
  const OVERVIEW = { page: 'overview', html: '<html>Overview</html>' };
  const plain = planBlock(['rework it - files: dashboard/overview/a.tsx']);

  interface Options {
    /** The project's committed manifest; the default names the page `overview`, or none for a project without screens. */
    manifest?: string | null;
    /** The pages the brief asks to check, as research recorded them. */
    checked?: string[];
    /** The log of every render of this run, which makes each one fail until the agent has been told. */
    failure?: string;
    /** A file of the run's attachments, named by the plan's approved look. */
    attached?: string;
    epicLook?: { page: string; picture: string };
    /** Whether the requirement list of the run is stored, so the plan's coverage is checked. */
    requirements?: boolean;
    /** The drawings the run's stored plan result holds from an earlier visit. */
    earlier?: { page: string; html: string }[];
    /** Whether a second plan visit runs after the first, on the same run, with the answers after the first visit's. */
    revisit?: boolean;
  }

  async function planWith(answer: string | string[], options: Options = {}) {
    const { manifest = MANIFEST, checked, failure, attached, epicLook, requirements, earlier, revisit } = options;
    const root = await mkdtemp(join(tmpdir(), 'swarmloop-plan-screens-'));
    await writeEnv(root);
    const tree = join(root, 'worktrees', 'PROJ-50', 'billing-api');
    mkdirSync(tree, { recursive: true });
    if (manifest) {
      // The steps read the committed manifest.
      gitWorktree(tree);
      writeFileSync(join(tree, '.swarmloop.json'), manifest);
      git(tree, ['add', '.swarmloop.json']);
      git(tree, ['-c', 'user.email=a@b.c', '-c', 'user.name=a', 'commit', '-q', '-m', 'manifest']);
    }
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
      if (checked) {
        // Research records the brief's pages in its result, which the plan reads for the epic's looks it keeps.
        const research = { summary: [], questions: [], impact: [], mechanisms: [], checkPages: checked };
        await app
          .get(DocumentRepository)
          .putDocument(seeded, ARTIFACTS.researchResult.kind, ARTIFACTS.researchResult.format(research));
        await app.get(DocumentRepository).putDocument(seeded, 'check_pages', JSON.stringify(checked));
      }
      if (requirements) {
        const list = [{ id: 'R1', text: 'ship the page' }];
        await app.get(DocumentRepository).putDocument(seeded, 'requirement_list', `${JSON.stringify(list)}\n`);
      }
      if (earlier) {
        const plan = { summary: [], plan: ['Do it'], questions: [], drawings: earlier };
        await app
          .get(DocumentRepository)
          .putDocument(seeded, ARTIFACTS.planResult.kind, ARTIFACTS.planResult.format(plan as never));
      }
      if (attached) {
        const file = await app.get(AttachmentStore).stage(attached, Buffer.from('png'));
        await app.get(AttachmentStore).claim('PROJ-50', [file.id]);
      }
      let done = await app.get(PipelineService).step('plan', 'PROJ-50');
      if (revisit) {
        const revise = { name: '', overview: '', items: ['rework it'], decision: 'revise' as const };
        await app
          .get(DocumentRepository)
          .putDocument(seeded, 'requirements', withPlan('{"prompt":"ship the field"}\n', revise));
        done = await app.get(PipelineService).step('plan', 'PROJ-50');
      }
      const run = await app.get(RunRepository).findRun('PROJ-50');
      const documents = app.get(DocumentRepository);
      const pages = await documents.latestBody('PROJ-50', 'check_pages');
      const stored = await documents.latestBody('PROJ-50', ARTIFACTS.planResult.kind);
      return {
        done,
        run,
        capture,
        tree,
        imagesRoot: imagesDir(new AppConfig(testEnv({ SWARMLOOP_ROOT: root })), 'PROJ-50'),
        attachmentsRoot: attachmentsDir(new AppConfig(testEnv({ SWARMLOOP_ROOT: root })), 'PROJ-50'),
        pages: pages === null ? null : (JSON.parse(pages) as string[]),
        revisions: (await app.get(PlanChatStore).read('PROJ-50')).revisions,
        stored: stored === null ? null : ARTIFACTS.planResult.parse(stored),
        calls: agent.mock.calls.map((call) => call[0] as AgentRunInput),
      };
    } finally {
      await app.close();
    }
  }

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

  it('draws the page the brief checks, shows its renders back and stores the drawings it kept', async () => {
    const drawn = planBlock(['draw it - files: dashboard/overview/a.tsx'], { drawings: [OVERVIEW] });
    const planned = await planWith([drawn, plain], { checked: ['overview'] });
    expect(planned.done.exitCode).toBe(0);
    expect(planned.run?.currentStep).toBe('plan-improve');
    expect(planned.capture.drawingCalls.map((call) => [call.page, call.name, call.round])).toEqual([
      ['overview', 'overview', '1'],
    ]);
    expect(readFileSync(join(planned.imagesRoot, 'plan', '1', 'overview.html'), 'utf8')).toBe('<html>Overview</html>');
    expect(readdirSync(planned.tree).filter((name) => name.endsWith('.html'))).toEqual([]);
    expect(planned.calls[1].prompt).toContain('/work/brief/images/plan/1/drawing-overview-20x10-light.png');
    expect(planned.stored?.drawings).toEqual([OVERVIEW]);
  });

  it('names the design rules, the page to draw and its page as it is now in the prompt', async () => {
    const planned = await planWith([plain], { checked: ['overview'] });
    const prompt = planned.calls[0].prompt;
    expect(prompt).toContain('The design rules of this project are in DESIGN.md');
    expect(prompt).toContain('- overview: sizes 20x10; schemes light');
    expect(prompt).toContain('/work/brief/images/plan/baseline/overview-20x10-light.png');
    expect(planned.calls[0].instructions).toContain('## Screens');
    expect(planned.capture.pageCalls).toEqual([expect.objectContaining({ pages: ['overview'], round: 'baseline' })]);
    expect(planned.stored?.drawings).toBeUndefined();
    expect(planned.stored?.approvedLooks).toBeUndefined();
  });

  it('tells the agent in the same launch what a drawing that failed to render logged', async () => {
    const drawn = planBlock(['draw it - files: dashboard/overview/a.tsx'], { drawings: [OVERVIEW] });
    const planned = await planWith([drawn, plain], { checked: ['overview'], failure: 'font "Plex" did not load' });
    expect(planned.calls).toHaveLength(2);
    expect(planned.calls[1].prompt).toContain('drawings: the drawing of "overview" failed to render');
    expect(planned.calls[1].prompt).toContain('font "Plex" did not load');
    expect(planned.capture.drawingCalls).toHaveLength(1);
    expect(planned.run?.currentStep).toBe('plan-improve');
  });

  it('names its drawn picture as an approved look of the run, and copies its render into the attachments', async () => {
    const drawn = planBlock(['draw it - files: dashboard/overview/a.tsx'], { drawings: [OVERVIEW] });
    const planned = await planWith([drawn, plain], { checked: ['overview'] });
    expect(planned.stored?.approvedLooks).toEqual([
      {
        page: 'overview',
        picture: '/work/brief/attachments/drawn-overview-20x10-light.png',
        scheme: 'light',
        width: 20,
        height: 10,
      },
    ]);
    expect(readdirSync(planned.attachmentsRoot)).toEqual(['drawn-overview-20x10-light.png']);
  });

  it("stores the person's approved look first, and the drawn look of another page after it", async () => {
    const manifest = JSON.stringify({
      version: 1,
      image: 'node:22',
      screens: {
        serve: 'npm start',
        url: 'http://localhost:3000',
        pages: [
          { name: 'overview', path: '/', sizes: [{ width: 20, height: 10 }] },
          { name: 'settings', path: '/settings', sizes: [{ width: 20, height: 10 }] },
        ],
      },
      design: { approval: 'agent' },
    });
    const person = { page: 'overview', picture: '/work/brief/attachments/look.png', scheme: 'light' as const };
    const drawnSettings = { page: 'settings', html: '<html>Settings</html>' };
    const both = planBlock(['rework it - files: dashboard/overview/a.tsx'], {
      approvedLooks: [person],
      drawings: [drawnSettings],
    });
    const planned = await planWith(both, { manifest, checked: ['overview', 'settings'], attached: 'look.png' });
    expect(planned.stored?.approvedLooks).toEqual([
      person,
      {
        page: 'settings',
        picture: '/work/brief/attachments/drawn-settings-20x10-light.png',
        scheme: 'light',
        width: 20,
        height: 10,
      },
    ]);
    expect(readdirSync(planned.attachmentsRoot)).toEqual(['drawn-settings-20x10-light.png', 'look.png']);
  });

  it('refuses a drawing of a page the brief does not name, and draws and captures nothing of it', async () => {
    const drawn = planBlock(['draw it - files: dashboard/overview/a.tsx'], { drawings: [OVERVIEW] });
    const planned = await planWith([drawn, plain], { checked: ['settings'] });
    expect(planned.calls[1].prompt).toContain('the drawing of "overview" may not be drawn');
    expect(planned.capture.drawingCalls).toEqual([]);
    expect(planned.capture.pageCalls).toEqual([]);
    expect(planned.run?.currentStep).toBe('plan-improve');
  });

  it('refuses a drawing of a page that a person picture of the epic already has, so a part draws nothing for it', async () => {
    const drawn = planBlock(['draw it - files: dashboard/overview/a.tsx'], { drawings: [OVERVIEW] });
    const look = { page: 'overview', picture: '/work/brief/attachments/backlogs.png' };
    const planned = await planWith([drawn, plain], { checked: ['overview'], epicLook: look });
    expect(planned.calls[1].prompt).toContain('the drawing of "overview" may not be drawn');
    expect(planned.capture.drawingCalls).toEqual([]);
  });

  it('stores the drawings it kept when the coverage correction replaces the plan', async () => {
    const drawn = planBlock(['draw it - files: dashboard/overview/a.tsx'], { drawings: [OVERVIEW] });
    const covering = planBlock(['draw it - files: dashboard/overview/a.tsx'], { covers: [['R1']] });
    const planned = await planWith([drawn, plain, covering], {
      checked: ['overview'],
      requirements: true,
    });
    expect(planned.calls).toHaveLength(3);
    expect(planned.calls[2].prompt).toContain('R1 is not covered');
    expect(planned.stored?.drawings).toEqual([OVERVIEW]);
    expect(planned.run?.currentStep).toBe('plan-improve');
  });

  it('keeps the drawings the stored plan holds for a page still drawn, when an OK visit draws nothing', async () => {
    const planned = await planWith([plain], { checked: ['overview'], earlier: [OVERVIEW] });
    expect(planned.capture.drawingCalls).toEqual([]);
    expect(planned.stored?.drawings).toEqual([OVERVIEW]);
  });

  it('drops a stored drawing of a page the visit no longer draws', async () => {
    const planned = await planWith([plain], {
      checked: ['overview'],
      earlier: [{ page: 'settings', html: '<html/>' }],
    });
    expect(planned.stored?.drawings).toBeUndefined();
  });

  describe('asking for the OK of the pictures again', () => {
    const approving = MANIFEST.replace('"agent"', '"person"');
    const again = planBlock([], { askPictures: 'Here they are again.' });

    it('offers askPictures when a person approves, and not when the agent does', async () => {
      const person = await planWith(plain, { manifest: approving });
      expect(person.calls[0].prompt).toContain('askPictures');
      const agent = await planWith(plain);
      expect(agent.calls[0].prompt).not.toContain('askPictures');
    });

    it('tells the agent there is nothing to ask when the visit drew nothing and no ask showed a picture', async () => {
      const planned = await planWith([again, plain], { manifest: approving });
      expect(planned.calls).toHaveLength(2);
      expect(planned.calls[1].prompt).toContain('no picture to ask about');
      expect(planned.stored?.askPictures).toBeUndefined();
    });
  });

  it('makes no drawing and names no screens to a project without them', async () => {
    const planned = await planWith([planBlock(['add the field'], { drawings: [OVERVIEW] })], {
      manifest: null,
      checked: ['overview'],
    });
    expect(planned.capture.drawingCalls).toEqual([]);
    expect(planned.calls[0].prompt).not.toContain('## Screens');
    expect(planned.calls[0].prompt).not.toContain('drawings');
  });

  describe('the checked pages a plan leaves', () => {
    const look = { page: 'overview', picture: '/work/brief/attachments/backlogs.png' };

    it("adds the page of the epic's approved look for a part, though research named none", async () => {
      const planned = await planWith(plain, { epicLook: look });
      expect(planned.pages).toEqual(['overview']);
    });

    it('adds the page of its own approved look to the pages research named', async () => {
      const own = planBlock(['rework it - files: dashboard/overview/a.tsx'], {
        approvedLooks: [{ page: 'overview', picture: '/work/brief/attachments/look.png', scheme: 'light' }],
      });
      const planned = await planWith(own, { checked: ['settings'], attached: 'look.png' });
      expect(planned.pages).toEqual(['settings', 'overview']);
    });

    it('writes no checked pages for a run without looks', async () => {
      expect((await planWith(plain)).pages).toBeNull();
      expect((await planWith(plain, { checked: ['overview'] })).pages).toEqual(['overview']);
    });

    it('captures and draws no page the brief does not name', async () => {
      const planned = await planWith(plain);
      expect(planned.capture.pageCalls).toEqual([]);
      expect(planned.capture.drawingCalls).toEqual([]);
    });
  });

  describe('a plan that names the approved picture of a page', () => {
    const looking = (page: string, picture: string, drawings: { page: string; html: string }[] = []) =>
      planBlock(['rework it - files: dashboard/overview/a.tsx'], {
        approvedLooks: [{ page, picture, scheme: 'light' }],
        ...(drawings.length > 0 ? { drawings } : {}),
      });

    it('refuses a look that names no attached file, and goes on once the agent names a real one', async () => {
      const answers = [
        looking('overview', '/work/brief/attachments/nope.png'),
        looking('overview', '/work/brief/attachments/look.png'),
      ];
      const planned = await planWith(answers, { attached: 'look.png' });
      expect(planned.calls).toHaveLength(2);
      expect(planned.calls[1].prompt).toContain(
        'approvedLooks: /work/brief/attachments/nope.png is not a file attached to this task or its epic',
      );
      expect(planned.run?.currentStep).toBe('plan-improve');
    });

    it('goes through when it names an attachment of the run, and refuses a drawing of that page', async () => {
      const answers = [
        looking('overview', '/work/brief/attachments/look.png', [OVERVIEW]),
        looking('overview', '/work/brief/attachments/look.png'),
      ];
      const planned = await planWith(answers, { attached: 'look.png', checked: ['overview'] });
      expect(planned.calls).toHaveLength(2);
      expect(planned.calls[1].prompt).toContain('the drawing of "overview" may not be drawn');
      expect(planned.capture.drawingCalls).toEqual([]);
      expect(planned.run?.currentStep).toBe('plan-improve');
    });
  });

  describe('the page changes a plan makes', () => {
    const TWO_PAGES = JSON.stringify({
      version: 1,
      image: 'node:22',
      screens: {
        serve: 'npm start',
        url: 'http://localhost:3000',
        pages: [
          { name: 'overview', path: '/', sizes: [{ width: 20, height: 10 }] },
          { name: 'settings', path: '/settings', sizes: [{ width: 20, height: 10 }] },
        ],
      },
      design: { approval: 'agent' },
    });
    const takeOffSettings = [{ page: 'settings', action: 'remove', reason: 'the brief no longer checks it' }];

    it('stores the shorter checked list and one revision with the page and its reason', async () => {
      const answer = planBlock(['rework it - files: dashboard/overview/a.tsx'], { pageChanges: takeOffSettings });
      const planned = await planWith(answer, { manifest: TWO_PAGES, checked: ['overview', 'settings'] });
      expect(planned.pages).toEqual(['overview']);
      expect(planned.revisions).toEqual([
        expect.objectContaining({
          reason: 'Checked pages: took off settings',
          summary: 'Took off 1 page',
          pages: takeOffSettings,
        }),
      ]);
    });

    it('takes a page off a project whose manifest has no screens block', async () => {
      const answer = planBlock(['add the field'], { pageChanges: takeOffSettings });
      const manifest = JSON.stringify({ version: 1, image: 'node:22' });
      const planned = await planWith(answer, { manifest, checked: ['settings'] });
      expect(planned.pages).toEqual([]);
      expect(planned.revisions).toEqual([expect.objectContaining({ reason: 'Checked pages: took off settings' })]);
    });

    it('sends an added page the screens do not name back to the agent, and stores nothing', async () => {
      const ghost = [{ page: 'ghost', action: 'add', reason: 'the brief asks for it' }];
      const answers = [planBlock(['rework it - files: dashboard/overview/a.tsx'], { pageChanges: ghost }), plain];
      const planned = await planWith(answers, { manifest: TWO_PAGES, checked: ['overview'] });
      expect(planned.calls).toHaveLength(2);
      expect(planned.calls[1].prompt).toContain('cannot add ghost: the screens do not name a page of that name');
      expect(planned.pages).toEqual(['overview']);
      expect(planned.revisions).toEqual([]);
    });

    it('sends a take-off of a page with an approved picture back to the agent, and keeps the page', async () => {
      const look = { page: 'overview', picture: '/work/brief/attachments/look.png', scheme: 'light' };
      const dropOverview = [{ page: 'overview', action: 'remove', reason: 'nobody checks it' }];
      const answers = [
        planBlock(['rework it - files: dashboard/overview/a.tsx'], {
          approvedLooks: [look],
          pageChanges: dropOverview,
        }),
        plain,
      ];
      const planned = await planWith(answers, { manifest: TWO_PAGES, checked: ['overview'], attached: 'look.png' });
      expect(planned.calls).toHaveLength(2);
      expect(planned.calls[1].prompt).toContain(
        'cannot take off overview: it has an approved look, and approved looks are always checked',
      );
      expect(planned.pages).toEqual(['overview']);
      expect(planned.revisions).toEqual([]);
    });

    it('takes a page off although this visit drew it, and makes no look from that drawing', async () => {
      const drawnSettings = planBlock(['draw it - files: dashboard/overview/a.tsx'], {
        drawings: [{ page: 'settings', html: '<html>Settings</html>' }],
      });
      const takeOff = planBlock(['rework it - files: dashboard/overview/a.tsx'], { pageChanges: takeOffSettings });
      const planned = await planWith([drawnSettings, takeOff], {
        manifest: TWO_PAGES,
        checked: ['overview', 'settings'],
      });
      expect(planned.pages).toEqual(['overview']);
      expect(planned.stored?.approvedLooks ?? []).toEqual([]);
      expect(planned.revisions).toEqual([expect.objectContaining({ reason: 'Checked pages: took off settings' })]);
    });

    it('makes no look of a stored drawing of a page the checked list no longer has', async () => {
      const planned = await planWith(plain, {
        manifest: TWO_PAGES,
        checked: ['overview'],
        earlier: [{ page: 'settings', html: '<html>Settings</html>' }],
      });
      expect(planned.pages).toEqual(['overview']);
      expect(planned.stored?.approvedLooks ?? []).toEqual([]);
      expect((planned.stored?.approvedLooks ?? []).map((look) => look.page)).not.toContain('settings');
      expect(planned.revisions).toEqual([]);
      expect(planned.capture.drawingCalls.map((call) => call.page)).not.toContain('settings');
      expect(planned.capture.pageCalls.flatMap((call) => call.pages)).not.toContain('settings');
    });

    it('stays off through a further visit that draws nothing, when the take-off came after its drawing', async () => {
      const drawnSettings = planBlock(['draw it - files: dashboard/overview/a.tsx'], {
        drawings: [{ page: 'settings', html: '<html>Settings</html>' }],
      });
      const takeOff = planBlock(['rework it - files: dashboard/overview/a.tsx'], { pageChanges: takeOffSettings });
      const planned = await planWith([drawnSettings, takeOff, plain], {
        manifest: TWO_PAGES,
        checked: ['overview', 'settings'],
        revisit: true,
      });
      expect(planned.calls).toHaveLength(3);
      expect(planned.pages).toEqual(['overview']);
      expect(planned.stored?.approvedLooks ?? []).toEqual([]);
      expect(planned.revisions).toEqual([expect.objectContaining({ reason: 'Checked pages: took off settings' })]);
    });

    it('refuses to take off a page whose drawing was approved by an earlier visit', async () => {
      const drawnSettings = planBlock(['draw it - files: dashboard/overview/a.tsx'], {
        drawings: [{ page: 'settings', html: '<html>Settings</html>' }],
      });
      const takeOff = planBlock(['rework it - files: dashboard/overview/a.tsx'], { pageChanges: takeOffSettings });
      const planned = await planWith([drawnSettings, plain, takeOff, plain], {
        manifest: TWO_PAGES,
        checked: ['overview', 'settings'],
        revisit: true,
      });
      expect(planned.calls).toHaveLength(4);
      expect(planned.calls[3].prompt).toContain(
        'cannot take off settings: it has an approved look, and approved looks are always checked',
      );
      expect(planned.pages).toEqual(['overview', 'settings']);
      expect(planned.revisions).toEqual([]);
    });
  });
});
