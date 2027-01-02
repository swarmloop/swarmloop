import type Joi from 'joi';
import { readResult } from '../../read-result';
import { resultPrompt } from '../../result-prompt';
import { block } from '../../result.spec-helpers';
import { planReplyFor } from './reply';

const TASK = {
  id: 'a',
  title: 'Add it',
  depends: [],
  files: ['a.ts'],
  proof: 'a.spec.ts',
  description: 'Adds it.',
};

const CHANGE = { type: 'feat', subject: 'Add it' };

const fields = (shape: Parameters<typeof planReplyFor>[0]): string[] =>
  Object.keys((planReplyFor(shape).schema as Joi.Schema).describe().keys as object);

const planReply = planReplyFor({ split: true, subtask: false });

describe('plan reply result', () => {
  it('reads a reply alone, and a reply with a plan, requirements and an escalation', () => {
    expect(readResult(planReply, block({ reply: 'Done.' })).ok).toBe(true);
    const full = readResult(
      planReply,
      block({ reply: 'Added.', escalate: 'Which one?', requirements: ['new'], summary: ['why'], plan: ['item'] }),
    );
    expect(full.ok && full.value).toMatchObject({ reply: 'Added.', escalate: 'Which one?', requirements: ['new'] });
  });

  it('needs a reply, and refuses a plan with tasks', () => {
    const none = readResult(planReply, block({ plan: ['item'] }));
    expect(none.ok === false && none.errors).toEqual([expect.stringContaining('reply: ')]);
    const both = readResult(planReply, block({ reply: 'x', plan: ['item'], tasks: [{ ...TASK, change: CHANGE }] }));
    expect(both.ok === false && both.errors).toEqual(['result: plan and tasks cannot both be filled in']);
  });

  it('asks a reply for contract items, and refuses a string entry', () => {
    const asked = planReplyFor({ split: true, subtask: false });
    expect(readResult(asked, block({ reply: 'x', contract: ['old'], tasks: [TASK] })).ok).toBe(false);
    const item = { id: 'api', text: 'rule', owner: 'a' };
    expect(readResult(asked, block({ reply: 'x', contract: [item], tasks: [{ ...TASK, change: CHANGE }] })).ok).toBe(
      true,
    );
  });

  it('asks the change of each task it adds, and leaves the change of the plan optional', () => {
    const asked = planReplyFor({ split: true, subtask: false });
    const refused = readResult(asked, block({ reply: 'x', tasks: [TASK] }));
    expect(refused.ok === false && refused.errors).toEqual([expect.stringContaining('tasks.0.change')]);
    expect(readResult(asked, block({ reply: 'x', tasks: [{ ...TASK, change: CHANGE }] })).ok).toBe(true);
    expect(readResult(planReply, block({ reply: 'x', summary: ['why'], plan: ['item'] })).ok).toBe(true);
  });

  it('says in the prompt that reply is a short answer in plain words with markdown where it helps', () => {
    const text = resultPrompt(planReplyFor({ split: false, subtask: false }));
    expect(text).toContain(
      '- reply (string, required): A short answer in plain words for a person, markdown where it helps',
    );
    expect(text).toContain('- escalate (string, optional)');
    expect(text).toContain('- requirements (array of string, optional)');
    expect(text).toContain('- plan (array of string, optional)');
  });

  it('hides the split keys when the run may not split, and shows them when it may', () => {
    expect(fields({ split: false, subtask: false })).not.toEqual(expect.arrayContaining(['tasks']));
    expect(fields({ split: false, subtask: false })).not.toEqual(expect.arrayContaining(['contract', 'keep']));
    expect(fields({ split: true, subtask: false })).toEqual(expect.arrayContaining(['tasks', 'contract', 'keep']));
    expect(fields({ split: true, subtask: false })).not.toContain('needs');
    expect(fields({ split: true, subtask: true })).toContain('needs');
  });

  describe('partActions', () => {
    const actions = ['decision', 'addTask', 'changeTask', 'dropTask', 'requirements', 'contract', 'keep'];

    it('shows the action keys and hides the plan keys and the tasks', () => {
      const shown = fields({ split: true, subtask: false, partActions: true });
      expect(shown).toEqual(expect.arrayContaining(['reply', 'escalate', ...actions]));
      expect(shown).not.toEqual(expect.arrayContaining(['plan']));
      expect(shown).not.toEqual(expect.arrayContaining(['tasks']));
    });

    it('combines with the own turn and with a held turn', () => {
      expect(fields({ split: true, subtask: false, answerOnly: true, acts: true, partActions: true })).toEqual([
        'reply',
        'escalate',
        'resume',
        'replay',
        ...actions,
      ]);
      const held = fields({ split: true, subtask: true, held: { part: true }, partActions: true });
      expect(held).toEqual(expect.arrayContaining(['reply', 'skip', 'passOn', ...actions]));
      expect(held).not.toEqual(expect.arrayContaining(['tasks', 'plan', 'escalate']));
    });

    it('reads a decision with an added task, and leaves every other shape without the action keys', () => {
      const asked = planReplyFor({ split: true, subtask: false, partActions: true });
      const given = { reply: 'Added.', decision: 'go', addTask: [{ ...TASK, change: CHANGE }] };
      expect(readResult(asked, block(given)).ok).toBe(true);
      expect(fields({ split: true, subtask: false })).not.toContain('addTask');
      expect(fields({ split: true, subtask: false, answerOnly: true })).toEqual(['reply', 'escalate']);
    });
  });

  it('says in the result text that an instruction is only for what implement has to change, and that a ruled-out finding closes without one', () => {
    const text = resultPrompt(planReplyFor({ split: false, subtask: false, answerOnly: true, finding: true }));
    expect(text).toContain(
      '- instruction (string, optional): What implement has to change, a change of the plan included.',
    );
    expect(text).toContain('Give it only when implement has something to change');
    expect(text).toContain('a ruled-out finding with nothing to change closes without one');
  });

  it('shows only reply and escalate for answerOnly', () => {
    expect(fields({ split: true, subtask: false, answerOnly: true })).toEqual(['reply', 'escalate']);
  });

  it('adds a required finding and an optional instruction to an answer about a reviewer finding', () => {
    const shape = { split: false, subtask: false, answerOnly: true, finding: true };
    expect(fields(shape)).toEqual(['reply', 'escalate', 'finding', 'instruction']);
    const answer = planReplyFor(shape);
    expect(readResult(answer, block({ reply: 'It stands.', finding: 'holds' })).ok).toBe(true);
    const full = readResult(answer, block({ reply: 'No.', finding: 'ruled-out', instruction: 'Keep the plan.' }));
    expect(full.ok && full.value).toMatchObject({ finding: 'ruled-out', instruction: 'Keep the plan.' });
    expect(readResult(answer, block({ reply: 'It stands.' })).ok).toBe(false);
    expect(readResult(answer, block({ reply: 'It stands.', finding: 'maybe' })).ok).toBe(false);
  });

  describe('page changes', () => {
    const PAGE = { page: 'backlogs', action: 'add', reason: 'the brief asks for it' };

    it('offers pageChanges with the flag in the plain and the partActions shapes, and reads it', () => {
      const plain = { split: true, subtask: false, pageChanges: true };
      expect(fields(plain)).toContain('pageChanges');
      expect(readResult(planReplyFor(plain), block({ reply: 'Added.', pageChanges: [PAGE] }))).toMatchObject({
        ok: true,
        value: { pageChanges: [PAGE] },
      });
      const actions: Parameters<typeof planReplyFor>[0] = {
        split: true,
        subtask: false,
        partActions: true,
        pageChanges: true,
      };
      expect(fields(actions)).toEqual(expect.arrayContaining(['pageChanges', 'decision', 'addTask']));
      expect(fields(actions)).not.toContain('plan');
    });

    it('refuses a page change without a reason', () => {
      const asked = planReplyFor({ split: false, subtask: false, pageChanges: true });
      expect(readResult(asked, block({ reply: 'x', pageChanges: [{ page: 'backlogs', action: 'add' }] })).ok).toBe(
        false,
      );
    });

    it('is absent without the flag, in the plain and the partActions shapes', () => {
      expect(fields({ split: true, subtask: false })).not.toContain('pageChanges');
      expect(fields({ split: true, subtask: false, partActions: true })).not.toContain('pageChanges');
    });

    it('shows pageChanges in the plain and the finding answer only with the flag, and never in a held shape', () => {
      const answers: Parameters<typeof planReplyFor>[0][] = [
        { split: false, subtask: false, answerOnly: true },
        { split: false, subtask: false, answerOnly: true, finding: true },
      ];
      for (const answer of answers) {
        expect(fields({ ...answer, pageChanges: true })).toContain('pageChanges');
        expect(fields(answer)).not.toContain('pageChanges');
      }
      const held: Parameters<typeof planReplyFor>[0][] = [
        { split: true, subtask: true, held: { part: true } },
        { split: false, subtask: false, held: { part: false } },
      ];
      for (const shape of held) expect(fields({ ...shape, pageChanges: true })).not.toContain('pageChanges');
    });

    it('offers no askPictures in any shape', () => {
      const shapes: Parameters<typeof planReplyFor>[0][] = [
        { split: true, subtask: false },
        { split: false, subtask: true },
        { split: true, subtask: false, partActions: true },
        { split: false, subtask: false, answerOnly: true, finding: true },
        { split: false, subtask: false, held: { part: false } },
      ];
      for (const shape of shapes) expect(fields(shape)).not.toContain('askPictures');
    });

    it('reads a page change of a plain answer with the flag', () => {
      const PAGE = { page: 'backlogs', action: 'remove', reason: 'the brief drops it' };
      const answer = planReplyFor({ split: false, subtask: false, answerOnly: true, pageChanges: true });
      expect(readResult(answer, block({ reply: 'Off.', pageChanges: [PAGE] }))).toMatchObject({
        ok: true,
        value: { pageChanges: [PAGE] },
      });
    });
  });

  describe('held', () => {
    const part = planReplyFor({ split: true, subtask: true, held: { part: true } });
    const run = planReplyFor({ split: false, subtask: false, held: { part: false } });

    it('shows the four acts of a part, and no plan, tasks, requirements or escalation', () => {
      const names = fields({ split: true, subtask: true, held: { part: true } });
      expect(names).toEqual(expect.arrayContaining(['reply', 'resume', 'replay', 'skip', 'passOn']));
      for (const hidden of ['plan', 'tasks', 'escalate', 'requirements', 'needs', 'contract', 'keep']) {
        expect(names).not.toContain(hidden);
      }
    });

    it('shows no skip and no tasks for a run that is not a part', () => {
      const names = fields({ split: false, subtask: false, held: { part: false } });
      expect(names).toEqual(expect.arrayContaining(['reply', 'resume', 'replay', 'passOn']));
      expect(names).not.toContain('skip');
      expect(names).not.toContain('tasks');
      expect(names).not.toContain('escalate');
    });

    it('reads a skip of a part and a passOn line', () => {
      expect(readResult(part, block({ reply: 'Not needed.', skip: 'backlog-screen' })).ok).toBe(true);
      const passed = readResult(run, block({ reply: 'Cannot go on.', passOn: 'The tests need the person.' }));
      expect(passed.ok && passed.value).toMatchObject({ passOn: 'The tests need the person.' });
    });

    it('refuses a blank skip or passOn line', () => {
      expect(readResult(part, block({ reply: 'x', skip: '  ' })).ok).toBe(false);
      expect(readResult(run, block({ reply: 'x', passOn: '' })).ok).toBe(false);
    });

    it('refuses two actions together, resume with replay and skip with passOn', () => {
      const both = readResult(
        part,
        block({ reply: 'x', resume: true, replay: { step: 'plan', instruction: 'Again.' } }),
      );
      expect(both.ok === false && both.errors).toEqual(['result: resume and replay cannot both be given']);
      const skipped = readResult(part, block({ reply: 'x', skip: 'a', passOn: 'Line.' }));
      expect(skipped.ok === false && skipped.errors).toEqual(['result: skip and passOn cannot both be given']);
    });
  });

  describe('acts', () => {
    const shape = { split: false, subtask: false, answerOnly: true, acts: true };
    const acting = planReplyFor(shape);

    it('shows resume and replay after the answer-only fields, and in no other shape', () => {
      expect(fields(shape)).toEqual(['reply', 'escalate', 'resume', 'replay']);
      expect(fields({ split: false, subtask: false, answerOnly: true })).toEqual(['reply', 'escalate']);
      expect(fields({ split: true, subtask: false })).not.toEqual(expect.arrayContaining(['resume', 'replay']));
    });

    it('leaves skip and passOn out of the acts-only shape', () => {
      expect(fields(shape)).not.toEqual(expect.arrayContaining(['skip', 'passOn']));
    });

    it('reads a resume, and a replay with its step and instruction', () => {
      const resume = readResult(acting, block({ reply: 'On it.', resume: true }));
      expect(resume.ok && resume.value).toMatchObject({ resume: true });
      const replay = readResult(
        acting,
        block({ reply: 'Again.', replay: { step: 'implement', instruction: 'Fix it.' } }),
      );
      expect(replay.ok && replay.value).toMatchObject({ replay: { step: 'implement', instruction: 'Fix it.' } });
    });

    it('refuses resume and replay together', () => {
      const both = readResult(
        acting,
        block({ reply: 'x', resume: true, replay: { step: 'plan', instruction: 'Plan again.' } }),
      );
      expect(both.ok === false && both.errors).toEqual(['result: resume and replay cannot both be given']);
    });

    it('refuses a replay with no step, no instruction, a blank one, done or an unknown step', () => {
      const replay = (value: unknown) => readResult(acting, block({ reply: 'x', replay: value })).ok;
      expect(replay({ instruction: 'Fix it.' })).toBe(false);
      expect(replay({ step: 'implement' })).toBe(false);
      expect(replay({ step: 'implement', instruction: '  ' })).toBe(false);
      expect(replay({ step: 'done', instruction: 'Fix it.' })).toBe(false);
      expect(replay({ step: 'nowhere', instruction: 'Fix it.' })).toBe(false);
    });
  });
});
