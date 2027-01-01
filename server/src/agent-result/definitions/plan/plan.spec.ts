import { readResult } from '../../read-result';
import { resultPrompt } from '../../result-prompt';
import { block } from '../../result.spec-helpers';
import { completePlan, plan, planFor } from './plan';
import type { PlanResult } from './plan';
import { completePlanImprove, planImprove, planImproveFor } from './improve';
import type { PlanImproveResult } from './improve';
import { subtaskAnswer } from '../starter/subtask-answer';
import { resultArtifactCodec } from '../../result-codec';

const TASK = {
  id: 'a',
  title: 'Add it',
  depends: [],
  files: ['a.ts'],
  proof: 'a.spec.ts',
  description: 'Adds it.',
};
const CHANGE = { type: 'feat', subject: 'Add the field' };
const ASKED_TASK = { ...TASK, change: CHANGE };
const PLAN = { summary: ['why'], plan: ['add the field - files: a.ts - proof: a.spec.ts'] };

describe('plan result', () => {
  it('reads a valid plan block and fills in the fields that were left out', () => {
    expect(readResult(plan, block(PLAN))).toEqual({
      ok: true,
      value: { ...PLAN, covers: [], mechanism: [], apart: [], questions: [], contract: [], tasks: [], keep: [] },
    });
  });

  it('reads a stored entry of outOfScope from before files existed, and refuses it when asked', () => {
    const old = { ...PLAN, outOfScope: [{ what: 'the cache', needed: false }] };
    expect(readResult(plan, block(old))).toMatchObject({
      ok: true,
      value: { outOfScope: [{ what: 'the cache', needed: false, files: [] }] },
    });
    expect(readResult(planFor({ split: false, subtask: true }), block(old)).ok).toBe(false);
  });

  it('reads the mechanism of each plan item and of each task, and defaults both to []', () => {
    const named = readResult(plan, block({ ...PLAN, mechanism: ['backlog'] }));
    expect(named.ok && (named.value as PlanResult).mechanism).toEqual(['backlog']);
    const bare = readResult(plan, block(PLAN));
    expect(bare.ok && (bare.value as PlanResult).mechanism).toEqual([]);
    const split = readResult(
      plan,
      block({ summary: [], contract: ['rule'], tasks: [{ ...TASK, mechanisms: ['backlog'] }] }),
    );
    expect(split.ok && (split.value as PlanResult).tasks[0].mechanisms).toEqual(['backlog']);
    const unnamed = readResult(plan, block({ summary: [], contract: ['rule'], tasks: [TASK] }));
    expect(unnamed.ok && (unnamed.value as PlanResult).tasks[0].mechanisms).toEqual([]);
    expect(completePlan(PLAN)).toMatchObject({ mechanism: [] });
  });

  it('reads the mechanism of each plan-improve item and of each task, and defaults both to []', () => {
    const named = readResult(planImprove, block({ ...PLAN, mechanism: ['backlog'] }));
    expect(named.ok && (named.value as PlanImproveResult).mechanism).toEqual(['backlog']);
    const bare = readResult(planImprove, block(PLAN));
    expect(bare.ok && (bare.value as PlanImproveResult).mechanism).toEqual([]);
    const split = readResult(
      planImprove,
      block({ summary: [], contract: ['rule'], tasks: [{ ...TASK, mechanisms: ['backlog'] }] }),
    );
    expect(split.ok && (split.value as PlanImproveResult).tasks[0].mechanisms).toEqual(['backlog']);
    expect(completePlanImprove(PLAN)).toMatchObject({ mechanism: [] });
  });

  it('reads the places a plan keeps apart in plan and in plan-improve, and a stored result without them as []', () => {
    const apart = [{ file: 'src/other.ts', why: 'it does another job' }];
    const planned = readResult(plan, block({ ...PLAN, apart }));
    expect(planned.ok && (planned.value as PlanResult).apart).toEqual(apart);
    const improved = readResult(planImprove, block({ ...PLAN, apart }));
    expect(improved.ok && (improved.value as PlanImproveResult).apart).toEqual(apart);
    const bare = readResult(plan, block(PLAN));
    expect(bare.ok && (bare.value as PlanResult).apart).toEqual([]);
    expect(completePlan({ ...PLAN, apart })).toMatchObject({ apart });
    expect(completePlanImprove({ ...PLAN, apart })).toMatchObject({ apart });
    expect(completePlanImprove(PLAN)).toMatchObject({ apart: [] });
  });

  it('reads questions in place of a plan, and a split in place of both', () => {
    expect(readResult(plan, block({ summary: [], questions: ['which?'] })).ok).toBe(true);
    expect(readResult(plan, block({ summary: [], contract: ['rule'], tasks: [TASK] })).ok).toBe(true);
  });

  it('reads askPictures in place of a plan, questions and tasks, and only for a project with screens and an approver', () => {
    const asks = { summary: [], change: CHANGE, askPictures: 'Here they are again.' };
    const shape = { split: false, subtask: false };
    const offered = planFor({ ...shape, screens: true, approves: true });
    expect(readResult(offered, block(asks)).ok).toBe(true);
    const together = readResult(offered, block({ ...asks, questions: ['which?'] }));
    expect(together.ok === false && together.errors).toEqual([
      'result: askPictures is sent in place of plan, questions and tasks',
    ]);
    expect(readResult(offered, block({ ...PLAN, askPictures: 'again' })).ok).toBe(false);
    for (const hidden of [shape, { ...shape, screens: true }, { ...shape, approves: true }]) {
      expect(resultPrompt(planFor(hidden))).not.toContain('askPictures');
      expect(readResult(planFor(hidden), block(asks)).ok).toBe(false);
    }
    expect(resultPrompt(planFor({ split: true, subtask: true, screens: true, approves: true }))).toContain(
      'askPictures',
    );
    expect(completePlan(PLAN)).not.toHaveProperty('askPictures');
  });

  it('reads a plan and no questions when questions is an empty list', () => {
    expect(readResult(plan, block({ ...PLAN, questions: [] })).ok).toBe(true);
  });

  it('names a plan that also asks, and an answer that holds nothing', () => {
    const rule = 'exactly one of plan, questions and tasks must be filled in';
    const both = readResult(plan, block({ ...PLAN, questions: ['which?'] }));
    expect(both.ok === false && both.errors).toEqual([`result: ${rule}`]);
    const none = readResult(plan, block({ summary: [] }));
    expect(none.ok === false && none.errors).toEqual([`result: ${rule}`]);
    const split = readResult(plan, block({ ...PLAN, tasks: [TASK] }));
    expect(split.ok === false && split.errors).toEqual([`result: ${rule}`]);
  });

  it('reads drawings back unchanged, and refuses a bad page or state slug and a missing html', () => {
    const drawing = { page: 'backlogs', state: 'menu-open', html: '<p>menu</p>' };
    const page = { page: 'backlogs', html: '<p>page</p>' };
    const read = readResult(plan, block({ ...PLAN, drawings: [drawing, page] }));
    expect(read.ok && (read.value as PlanResult).drawings).toEqual([drawing, page]);
    const bad = readResult(
      plan,
      block({
        ...PLAN,
        drawings: [
          { page: '../backlogs', html: '<p></p>' },
          { page: 'backlogs', state: 'Menu Open', html: '<p></p>' },
          { page: 'backlogs' },
        ],
      }),
    );
    expect(bad.ok === false && bad.errors).toEqual([
      expect.stringContaining('drawings.0.page: '),
      expect.stringContaining('drawings.1.state: '),
      expect.stringContaining('drawings.2.html: '),
    ]);
  });

  it('reads the approved looks, each with its page and picture, and offers them only to a project with screens', () => {
    const looks = [{ page: 'backlogs', picture: '/work/brief/attachments/backlogs.png' }];
    const read = readResult(plan, block({ ...PLAN, approvedLooks: looks }));
    expect(read.ok && (read.value as PlanResult).approvedLooks).toEqual(looks);
    expect(readResult(plan, block({ ...PLAN, approvedLooks: [{ page: 'backlogs' }] })).ok).toBe(false);
    for (const page of ['../backlogs', 'Back Log', '-x']) {
      expect(readResult(plan, block({ ...PLAN, approvedLooks: [{ page, picture: looks[0].picture }] })).ok).toBe(false);
    }
    expect(resultPrompt(planFor({ split: false, subtask: false, screens: true }))).toContain('- approvedLooks[].page');
    expect(resultPrompt(planFor({ split: false, subtask: false, screens: true }))).toContain(
      '- approvedLooks[].scheme',
    );
    expect(resultPrompt(planFor({ split: false, subtask: false }))).not.toContain('approvedLooks');
    expect(resultPrompt(planFor({ split: false, subtask: false, screens: true }))).toContain('- approvedLooks[].state');
    expect(resultPrompt(planFor({ split: false, subtask: false, screens: true }))).toContain('- approvedLooks[].width');
    expect(resultPrompt(planFor({ split: false, subtask: false, screens: true }))).toContain(
      '- approvedLooks[].height',
    );
  });

  it('reads the state, width and height of an approved look, back unchanged, and refuses a size without its pair', () => {
    const picture = '/work/brief/attachments/menu.png';
    const drawn = { page: 'backlogs', picture, scheme: 'dark', state: 'menu-open', width: 390, height: 844 };
    const read = readResult(plan, block({ ...PLAN, approvedLooks: [drawn] }));
    expect(read.ok && (read.value as PlanResult).approvedLooks).toEqual([drawn]);
    const stateOnly = readResult(
      plan,
      block({ ...PLAN, approvedLooks: [{ page: 'backlogs', picture, state: 'open' }] }),
    );
    expect(stateOnly.ok).toBe(true);
    const widthOnly = readResult(plan, block({ ...PLAN, approvedLooks: [{ page: 'backlogs', picture, width: 390 }] }));
    expect(widthOnly.ok).toBe(false);
    const heightOnly = readResult(
      plan,
      block({ ...PLAN, approvedLooks: [{ page: 'backlogs', picture, height: 844 }] }),
    );
    expect(heightOnly.ok).toBe(false);
    const sized = (size: object) =>
      readResult(plan, block({ ...PLAN, approvedLooks: [{ page: 'backlogs', picture, ...size }] }));
    expect(sized({ width: 0, height: 844 }).ok).toBe(false);
    expect(sized({ width: 390.5, height: 844 }).ok).toBe(false);
    expect(
      readResult(plan, block({ ...PLAN, approvedLooks: [{ page: 'backlogs', picture, state: 'Open Menu' }] })).ok,
    ).toBe(false);
    expect(readResult(plan, block({ ...PLAN, approvedLooks: [{ page: 'backlogs', picture, state: '-x' }] })).ok).toBe(
      false,
    );
  });

  it('reads the scheme of an approved look, refuses one that is not light or dark, and reads a stored look without one', () => {
    const picture = '/work/brief/attachments/backlogs.png';
    const dark = readResult(plan, block({ ...PLAN, approvedLooks: [{ page: 'backlogs', picture, scheme: 'dark' }] }));
    expect(dark.ok && (dark.value as PlanResult).approvedLooks).toEqual([
      { page: 'backlogs', picture, scheme: 'dark' },
    ]);
    expect(
      readResult(plan, block({ ...PLAN, approvedLooks: [{ page: 'backlogs', picture, scheme: 'sepia' }] })).ok,
    ).toBe(false);
    const stored = readResult(plan, block({ ...PLAN, approvedLooks: [{ page: 'backlogs', picture }] }));
    expect(stored.ok && (stored.value as PlanResult).approvedLooks).toEqual([{ page: 'backlogs', picture }]);
  });

  it('lets a subtask send needs in place of all three', () => {
    expect(readResult(plan, block({ summary: [], needs: [{ id: 't0', what: 'the policy' }] })).ok).toBe(true);
  });

  it('names every schema error at once', () => {
    const read = readResult(plan, block({ plan: 'text', tasks: [{ id: 'a', files: 'a.ts' }], extra: 1 }));
    expect(read.ok === false && read.errors).toEqual(
      expect.arrayContaining([
        expect.stringContaining('summary: '),
        expect.stringContaining('plan: '),
        expect.stringContaining('tasks.0.title: '),
        expect.stringContaining('tasks.0.files: '),
        expect.stringContaining('tasks.0.proof: '),
        expect.stringContaining('tasks.0.description: '),
        expect.stringContaining('extra: '),
      ]),
    );
  });

  it('keeps colons, nested lists, numbered lines, blank lines and code whole in a description and a list item', () => {
    const description = [
      'Does it:',
      '- nested: yes',
      '  - deeper',
      '1. first',
      '2. second',
      '',
      '```ts',
      'const a = { b: 1 };',
      '```',
    ].join('\n');
    const item = 'add X - files: a.ts - proof: a.spec.ts "does: it"\n  - nested\n\n1. numbered';
    const split = readResult(plan, block({ summary: ['x: y'], contract: [item], tasks: [{ ...TASK, description }] }));
    expect(split.ok && (split.value as { tasks: { description: string }[] }).tasks[0].description).toBe(description);
    expect(split.ok && (split.value as PlanResult).contract).toEqual([{ id: '', text: item, owner: '' }]);
    const listed = readResult(plan, block({ summary: ['x'], plan: [item] }));
    expect(listed.ok && (listed.value as { plan: string[] }).plan).toEqual([item]);
  });

  it('asks a split for contract items with an id, a text and an owner, and refuses a string entry', () => {
    const asked = planFor({ split: true, subtask: false });
    const entry = { id: 'api', text: 'one rule\n  kept whole', owner: 'a' };
    const given = { summary: [], change: CHANGE, tasks: [ASKED_TASK] };
    const read = readResult(asked, block({ ...given, contract: [entry] }));
    expect(read.ok && (read.value as PlanResult).contract).toEqual([entry]);
    expect(readResult(asked, block({ ...given, contract: ['rule'] })).ok).toBe(false);
    expect(readResult(asked, block({ ...given, contract: [{ id: 'api', text: 'x' }] })).ok).toBe(false);
  });

  it('reads a stored plan_result that still carries mockups, and drops the key', () => {
    const mockups = [{ screen: 'overview', change: 'new', html: '<html></html>' }];
    const parsed = resultArtifactCodec<PlanResult>(plan).parse(JSON.stringify({ ...PLAN, mockups }));
    expect(parsed).not.toHaveProperty('mockups');
    expect(parsed.plan).toEqual(PLAN.plan);
  });

  it('reads a stored plan_result with string contract entries and items side by side', () => {
    const entry = { id: 'api', text: 'rule', owner: 'a' };
    const read = readResult(plan, block({ summary: [], contract: ['old', entry], tasks: [TASK] }));
    expect(read.ok && (read.value as PlanResult).contract).toEqual([{ id: '', text: 'old', owner: '' }, entry]);
    const improved = readResult(planImprove, block({ summary: [], contract: ['old'], tasks: [TASK] }));
    expect(improved.ok && (improved.value as PlanImproveResult).contract).toEqual([{ id: '', text: 'old', owner: '' }]);
  });

  it('lists every field with its type and description, only the ones a run is asked for', () => {
    const text = resultPrompt(plan);
    expect(text).toContain('- summary (array of string, required): Why this checklist, one line per entry');
    expect(text).toContain('- tasks[].description (string, required): What the task does, kept whole');
    expect(text).toContain('- needs[].id (string, required)');
    const plain = resultPrompt(planFor({ split: false, subtask: false }));
    expect(plain).toContain('- plan (array of string, optional)');
    expect(plain).not.toContain('tasks');
    expect(plain).not.toContain('needs');
    expect(plain).not.toContain('mockups');
    expect(plain).not.toContain('drawings');
    const screens = resultPrompt(planFor({ split: false, subtask: false, screens: true }));
    expect(screens).not.toContain('mockups');
    expect(screens).toContain('- drawings[].page (string, required)');
    expect(screens).toContain('- drawings[].html (string, required)');
    expect(resultPrompt(planFor({ split: true, subtask: false }))).toContain(
      '- tasks[].files (array of string, required)',
    );
    expect(resultPrompt(planFor({ split: false, subtask: true }))).toContain('- needs[].what (string, required)');
  });

  it('lists the change as required for a run asked for it, and as optional in the stored result', () => {
    expect(resultPrompt(planFor({ split: false, subtask: false }))).toContain('- change (object, required)');
    expect(resultPrompt(planFor({ split: true, subtask: false }))).toContain('- tasks[].change (object, required)');
    expect(resultPrompt(planImproveFor(false))).toContain('- change (object, required)');
    expect(resultPrompt(plan)).toContain('- change (object, optional)');
  });

  it('keeps the name and kind of the plan result for a run asked for fewer fields', () => {
    const asked = planFor({ split: false, subtask: false });
    expect([asked.name, asked.kind]).toEqual([plan.name, plan.kind]);
  });
});

describe('stored results without covers', () => {
  it('parse with covers and requirements empty', () => {
    const split = readResult(plan, block({ summary: [], contract: ['rule'], tasks: [TASK] }));
    expect(split.ok && (split.value as PlanResult).tasks[0].covers).toEqual([]);
    expect(completePlan(PLAN)).toMatchObject({ covers: [] });
    const improved = readResult(planImprove, block(PLAN));
    expect(improved).toMatchObject({ ok: true, value: { covers: [], requirements: [] } });
    expect(completePlanImprove(PLAN)).toMatchObject({ covers: [], requirements: [] });
  });

  it('keep the covers and requirements they hold', () => {
    const read = readResult(
      planImprove,
      block({ ...PLAN, covers: [['R1']], requirements: [{ id: 'R2', text: 'two' }] }),
    );
    expect(read).toMatchObject({ ok: true, value: { covers: [['R1']], requirements: [{ id: 'R2', text: 'two' }] } });
  });
});

describe('plan-improve result', () => {
  it('reads a plan, a split and an empty plan', () => {
    expect(readResult(planImprove, block(PLAN)).ok).toBe(true);
    expect(readResult(planImprove, block({ summary: [], contract: ['rule'], tasks: [TASK] })).ok).toBe(true);
    expect(readResult(planImprove, block({ summary: ['kept'] })).ok).toBe(true);
  });

  it('names a plan and tasks sent together', () => {
    const read = readResult(planImprove, block({ ...PLAN, tasks: [TASK] }));
    expect(read.ok === false && read.errors).toEqual(['result: plan and tasks cannot both be filled in']);
  });

  it('asks a run that may not split for the plan only', () => {
    expect(resultPrompt(planImproveFor(false))).not.toContain('tasks');
    expect(resultPrompt(planImproveFor(true))).toContain('- tasks[].proof (string, required)');
  });
});

describe('an answer read through the result a run was asked for', () => {
  const STRANGERS = { constructor: 'x', toString: 'y', other: 1 };

  it('keeps no name that is not a field of the plan result, an inherited one included', () => {
    const read = readResult(
      planFor({ split: false, subtask: false }),
      block({ ...PLAN, change: CHANGE, ...STRANGERS }),
    );
    const stored = completePlan(read.ok ? (read.value as Partial<PlanResult>) : {});
    expect(Object.keys(stored).sort()).toEqual([
      'apart',
      'change',
      'contract',
      'covers',
      'keep',
      'mechanism',
      'plan',
      'questions',
      'summary',
      'tasks',
    ]);
    expect(readResult(plan, block(stored)).ok).toBe(true);
  });

  it('keeps no name that is not a field of the plan-improve result, an inherited one included', () => {
    const read = readResult(planImproveFor(false), block({ ...PLAN, change: CHANGE, ...STRANGERS }));
    const stored = completePlanImprove(read.ok ? (read.value as Partial<PlanImproveResult>) : {});
    expect(Object.keys(stored).sort()).toEqual([
      'apart',
      'change',
      'contract',
      'covers',
      'keep',
      'mechanism',
      'plan',
      'requirements',
      'summary',
      'tasks',
    ]);
    expect(readResult(planImprove, block(stored)).ok).toBe(true);
  });
});

describe('page changes of a plan', () => {
  const PAGE = { page: 'backlogs', action: 'remove', reason: 'the screens no longer name it' };
  // A run that is not a stored result asks for `change`, so each refusal below is for the page change alone.
  const GIVEN = { ...PLAN, change: CHANGE };
  const asked = planFor({ split: false, subtask: false, pageChanges: true });

  it('lists pageChanges in the plan prompt only when the run may change its pages, not with screens alone', () => {
    expect(resultPrompt(asked)).toContain('- pageChanges[].page (string, required)');
    expect(resultPrompt(asked)).toContain('- pageChanges[].reason (string, required)');
    expect(resultPrompt(planFor({ split: false, subtask: false, screens: true }))).not.toContain('pageChanges');
  });

  it('lists pageChanges in the plan-improve prompt only with the flag', () => {
    expect(resultPrompt(planImproveFor(false, { pageChanges: true }))).toContain('- pageChanges[].action');
    expect(resultPrompt(planImproveFor(false))).not.toContain('pageChanges');
  });

  it('reads the page changes of a plan and of a plan-improve, and of the stored results', () => {
    expect(readResult(asked, block({ ...GIVEN, pageChanges: [PAGE] }))).toMatchObject({
      ok: true,
      value: { pageChanges: [PAGE] },
    });
    expect(readResult(plan, block({ ...PLAN, pageChanges: [PAGE] }))).toMatchObject({
      ok: true,
      value: { pageChanges: [PAGE] },
    });
    expect(readResult(planImprove, block({ ...PLAN, pageChanges: [PAGE] }))).toMatchObject({
      ok: true,
      value: { pageChanges: [PAGE] },
    });
    const improve = readResult(planImproveFor(true, { pageChanges: true }), block({ ...GIVEN, pageChanges: [PAGE] }));
    expect(improve).toMatchObject({ ok: true, value: { pageChanges: [PAGE] } });
  });

  it('refuses a page change without a reason, and one that is neither add nor remove', () => {
    const noReason = { page: 'backlogs', action: 'remove' };
    expect(readResult(asked, block({ ...GIVEN, pageChanges: [noReason] })).ok).toBe(false);
    expect(readResult(plan, block({ ...PLAN, pageChanges: [noReason] })).ok).toBe(false);
    expect(readResult(planImprove, block({ ...PLAN, pageChanges: [noReason] })).ok).toBe(false);
    expect(readResult(asked, block({ ...GIVEN, pageChanges: [{ ...PAGE, action: 'move' }] })).ok).toBe(false);
  });

  it('refuses an unknown key in a plan-improve that may split and has no page flag, as before', () => {
    expect(readResult(planImproveFor(true), block({ ...GIVEN, pageChanges: [PAGE] })).ok).toBe(false);
    const flagged = readResult(planImproveFor(true, { pageChanges: true }), block({ ...GIVEN, pageChanges: [PAGE] }));
    expect(flagged.ok).toBe(true);
  });

  it('leaves completePlan without a default for the page changes', () => {
    expect(completePlan(PLAN)).not.toHaveProperty('pageChanges');
    expect(completePlanImprove(PLAN)).not.toHaveProperty('pageChanges');
  });
});

describe('subtask answer result', () => {
  it('reads the answer whole, and names a missing one', () => {
    const answer = 'Use the helper:\n- one\n\n1. two';
    expect(readResult(subtaskAnswer, block({ answer }))).toEqual({ ok: true, value: { answer } });
    const read = readResult(subtaskAnswer, block({}));
    expect(read.ok === false && read.errors).toEqual(['answer: "answer" is required']);
  });
});
