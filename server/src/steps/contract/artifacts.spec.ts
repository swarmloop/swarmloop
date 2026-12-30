import { readdirSync, readFileSync } from 'fs';
import { join } from 'path';
import { STEPS } from '../../contract/steps/steps';
import { GOLDEN_DIR } from '../../testing/step-trace.spec-helpers';
import type { PartStart } from './artifacts-split';
import { ARTIFACTS, INSTRUCTIONS, REVIEWS, REVIEW_RESULTS, SERVICE_KINDS } from './artifacts';
import { RETIRED_REVIEWERS, STORED_REVIEWERS } from '../../contract/steps/steps';

interface Golden {
  reads?: Record<string, string[]>;
}

const entries = Object.values(ARTIFACTS);
const families = [INSTRUCTIONS, REVIEWS];
const files = readdirSync(GOLDEN_DIR).filter((name) => name.endsWith('.json'));
const goldens = files.map((name) => ({ name, golden: JSON.parse(readFileSync(join(GOLDEN_DIR, name), 'utf8')) }));

function documentsIn(value: unknown): { kind: string; body: string }[] {
  if (Array.isArray(value)) {
    return value.flatMap(documentsIn);
  }
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    const own = typeof record.kind === 'string' && typeof record.body === 'string' ? [record as never] : [];
    return [...own, ...Object.values(record).flatMap(documentsIn)];
  }
  return [];
}

const isService = (kind: string): boolean =>
  Object.keys(SERVICE_KINDS).some((owned) => kind === owned || kind.startsWith(`${owned}:`));
const isKnown = (kind: string): boolean =>
  entries.some((entry) => entry.kind === kind) || families.some((family) => family.matches(kind)) || isService(kind);

describe('artifact catalog', () => {
  it('lists every kind once', () => {
    const kinds = [
      ...entries.map((entry) => entry.kind),
      ...families.flatMap((family) => family.kinds),
      ...Object.keys(SERVICE_KINDS),
    ];
    expect(new Set(kinds).size).toBe(kinds.length);
  });

  it('registers the requirement list and its coverage with their writers and readers', () => {
    expect(ARTIFACTS.requirementList).toMatchObject({
      kind: 'requirement_list',
      writers: ['research', 'plan', 'plan-improve', 'implement'],
      readers: ['research', 'plan', 'plan-improve', 'code-review'],
    });
    expect(ARTIFACTS.requirementCoverage).toMatchObject({
      kind: 'requirement_coverage',
      writers: ['plan', 'plan-improve'],
      readers: ['plan-improve', 'implement', 'code-review'],
    });
  });

  it('round-trips the requirement list and its coverage through their codecs', () => {
    const list = [{ id: 'R1', text: 'first' }];
    const covered = [{ id: 'R1', text: 'first', items: ['item'] }];
    expect(ARTIFACTS.requirementList.parse(ARTIFACTS.requirementList.format(list))).toEqual(list);
    expect(ARTIFACTS.requirementCoverage.parse(ARTIFACTS.requirementCoverage.format(covered))).toEqual(covered);
    expect(ARTIFACTS.requirementList.summarize(list)).toBe('1 requirements: first');
    expect(ARTIFACTS.requirementCoverage.summarize([])).toBe('0 requirements');
  });

  it('registers the planner changes once, written by plan and implement, and round-trips them through their codec', () => {
    const changes = [
      { key: 'message-1', at: '2026-01-01T00:00:00Z', source: 'A person asked', answer: { decision: 'x' } },
    ];
    expect(ARTIFACTS.plannerChanges).toMatchObject({
      kind: 'planner_changes',
      writers: ['plan', 'implement'],
      external: true,
    });
    expect(ARTIFACTS.plannerChanges.parse(ARTIFACTS.plannerChanges.format(changes))).toEqual(changes);
    expect(ARTIFACTS.plannerChanges.summarize(changes)).toBe('1 planner changes: A person asked');
  });

  it('registers the pages a run checks, written by research, plan and plan-improve, and round-trips their names', () => {
    expect(ARTIFACTS.checkPages).toMatchObject({
      kind: 'check_pages',
      writers: ['research', 'plan', 'plan-improve'],
      readers: ['plan', 'plan-improve', 'implement', 'implement-improve', 'checks', 'code-review'],
    });
    const names = ['run', 'settings'];
    expect(ARTIFACTS.checkPages.parse(ARTIFACTS.checkPages.format(names))).toEqual(names);
    expect(ARTIFACTS.checkPages.parse(ARTIFACTS.checkPages.format([]))).toEqual([]);
  });

  it.each(entries.map((entry) => [entry.kind, entry] as const))('%s has a writer or is external', (_kind, entry) => {
    expect(entry.writers.length > 0 || entry.external === true).toBe(true);
  });

  it.each(entries.map((entry) => [entry.kind, entry] as const))('%s names only known steps', (_kind, entry) => {
    for (const step of [...entry.writers, ...entry.readers]) {
      expect(STEPS).toContain(step);
    }
  });

  it.each(goldens.map(({ name, golden }) => [name, golden] as const))(
    '%s round-trips every document body through its codec',
    (_name, golden) => {
      for (const { kind, body } of documentsIn(golden)) {
        const entry = entries.find((item) => item.kind === kind);
        if (entry) {
          expect(entry.format(entry.parse(body) as never)).toBe(body);
        }
      }
    },
  );

  it.each(goldens.map(({ name, golden }) => [name, golden] as const))(
    '%s holds only cataloged kinds',
    (_name, golden) => {
      for (const { kind } of documentsIn(golden)) {
        expect(isKnown(kind)).toBe(true);
      }
    },
  );

  it.each(goldens.map(({ name, golden }) => [name, golden as Golden] as const))(
    '%s reads only kinds listed with the reading step',
    (_name, golden) => {
      for (const [key, kinds] of Object.entries(golden.reads ?? {})) {
        const step = key.replace(/^code-review-.*/, 'code-review');
        for (const kind of kinds.filter((item) => item !== '*')) {
          const entry = entries.find((item) => item.kind === kind);
          if (entry) {
            expect(entry.readers).toContain(step);
          } else {
            expect(families.some((family) => family.matches(kind)) || isService(kind)).toBe(true);
          }
        }
      }
    },
  );

  it('registers the question parts for the two steps that ask a person', () => {
    expect(ARTIFACTS.questionParts).toMatchObject({
      kind: 'question_parts',
      writers: ['code-review', 'implement'],
      readers: ['implement'],
    });
    const parts = { decide: 'Is it?', sides: [], full: '', askedAt: '2026-11-15T07:11:43.444Z' };
    const stored = [{ question: 'Q', parts }];
    expect(ARTIFACTS.questionParts.parse(ARTIFACTS.questionParts.format(stored))).toEqual(stored);
    expect(ARTIFACTS.questionParts.summarize(stored)).toBe('1 questions: Is it?');
  });

  it('round-trips the answered questions and the part start', () => {
    const answered = [{ asker: 'a', decide: 'Which?', answer: 'This', at: '2026-11-15T07:11:43.444Z' }];
    expect(ARTIFACTS.answeredQuestions.parse(ARTIFACTS.answeredQuestions.format(answered))).toEqual(answered);
    expect(ARTIFACTS.answeredQuestions.summarize(answered)).toBe('1 answered questions: Which?');

    const start: PartStart = { type: 'answer', key: 'k', by: 'planner', level: null };
    const withAnswers = { ...start, answers: [{ kind: 'answers', id: 'q1', body: 'x' }] };
    for (const value of [start, withAnswers]) {
      expect(ARTIFACTS.partStart.parse(ARTIFACTS.partStart.format(value))).toEqual(value);
    }
    expect(ARTIFACTS.partStart.parse('')).toBeNull();
    expect(ARTIFACTS.partStart.format(null)).toBe('');
    expect(ARTIFACTS.partStart.summarize(start)).toBe('fields: type, key, by, level');
  });

  it('subtasks and contract are registered', () => {
    expect(ARTIFACTS.subtasks.kind).toBe('subtasks');
    expect(ARTIFACTS.subtasks.writers).toEqual(['plan', 'plan-improve', 'implement']);
    expect(ARTIFACTS.contract.kind).toBe('contract');
    expect(ARTIFACTS.contract.readers).toContain('implement');
  });

  it('keep lines are written by the steps that change the task list and read by the steps that use them', () => {
    expect(ARTIFACTS.keep.writers).toEqual(['plan', 'plan-improve', 'implement']);
    expect(ARTIFACTS.keep.readers).toEqual(['plan-improve', 'implement', 'code-review']);
  });

  it('registers the mechanisms written by research for the steps that plan, build and review', () => {
    expect(ARTIFACTS.mechanisms.writers).toEqual(['research']);
    expect(ARTIFACTS.mechanisms.readers).toEqual(['plan', 'plan-improve', 'implement', 'code-review']);
  });

  it('registers the research result for the steps that read it', () => {
    const entry = ARTIFACTS.researchResult;
    expect(entry.kind).toBe('research_result');
    expect(entry.writers).toEqual(['research']);
    expect(entry.readers).toEqual(['plan', 'plan-improve', 'implement', 'code-review', 'checks']);
    const value = {
      summary: ['why'],
      questions: ['a: b?'],
      impact: [],
      mechanisms: [],
      needs: [{ id: 't', what: 'x' }],
    };
    expect(entry.parse(entry.format(value))).toEqual(value);
    expect(() => entry.parse('{"summary":[]}')).toThrow('research_result is not valid');
  });

  it.each(STORED_REVIEWERS)('registers the %s review result with a codec that checks it', (reviewer) => {
    const entry = REVIEW_RESULTS[reviewer];
    expect(entry.kind).toBe(`review_${reviewer}_result`);
    expect(Object.values(ARTIFACTS)).toContain(entry);
    expect(entry.writers).toEqual(RETIRED_REVIEWERS.some((name) => name === reviewer) ? [] : ['code-review']);
    const sections = {
      code: { quality: 'checked', security: 'checked' },
      behavior: { regressions: 'x', performance: 'y' },
    };
    const value = {
      decision: 'return' as const,
      review: 'The parser drops a segment.',
      summary: ['one'],
      ...(reviewer in sections ? { sections: sections[reviewer as 'code'] } : {}),
    };
    expect(entry.parse(entry.format(value))).toEqual(value);
    expect(() => entry.parse('{"decision":"approve","review":"x","summary":[]}')).toThrow(
      `review_${reviewer}_result is not valid`,
    );
    expect(() => entry.parse('{"decision":"ok","summary":[]}')).toThrow('review');
  });

  it('registers the plan, plan-improve and subtask answer results', () => {
    expect([ARTIFACTS.planResult.kind, ARTIFACTS.planImproveResult.kind, ARTIFACTS.subtaskAnswerResult.kind]).toEqual([
      'plan_result',
      'plan_improve_result',
      'subtask_answer_result',
    ]);
    expect(ARTIFACTS.planResult.writers).toEqual(['plan']);
    expect(ARTIFACTS.planImproveResult.writers).toEqual(['plan-improve']);
    expect(ARTIFACTS.subtaskAnswerResult.external).toBe(true);
    const value = {
      summary: ['why'],
      plan: ['a - files: b: c'],
      covers: [],
      mechanism: [],
      apart: [],
      questions: [],
      contract: [],
      tasks: [],
      keep: [],
    };
    expect(ARTIFACTS.planResult.parse(ARTIFACTS.planResult.format(value))).toEqual(value);
    expect(() => ARTIFACTS.planResult.parse('{"summary":[],"plan":[],"questions":["a?"]}')).not.toThrow();
    expect(() => ARTIFACTS.planResult.parse('{"summary":[]}')).toThrow('plan_result is not valid');
    expect(() => ARTIFACTS.planImproveResult.parse('{"summary":[],"plan":["a"],"tasks":[{"id":"a"}]}')).toThrow(
      'plan_improve_result is not valid',
    );
    expect(ARTIFACTS.subtaskAnswerResult.parse('{"answer":"use it"}')).toEqual({ answer: 'use it' });
  });

  it('registers the kinds a starter and its subtask exchange next to the subtask answer', () => {
    const kinds = [
      ARTIFACTS.starterAnswerResult,
      ARTIFACTS.starterReport,
      ARTIFACTS.starterBriefing,
      ARTIFACTS.starterTaken,
      ARTIFACTS.mergeLook,
    ];
    expect(kinds.map((entry) => entry.kind)).toEqual([
      'starter_answer_result',
      'starter_report',
      'starter_briefing',
      'starter_taken',
      'merge_look',
    ]);
    expect(kinds.every((entry) => entry.external)).toBe(true);
    expect(ARTIFACTS.starterAnswerResult.parse('{"decision":"use it"}')).toEqual({ decision: 'use it' });
    expect(() => ARTIFACTS.starterAnswerResult.parse('{}')).toThrow('starter_answer_result is not valid');
    expect(ARTIFACTS.subtaskAnswerResult.kind).toBe('subtask_answer_result');
  });

  it('registers the epic round document for implement and code review', () => {
    expect(ARTIFACTS.epicRound.kind).toBe('epic_round');
    expect(ARTIFACTS.epicRound.writers).toEqual(['implement', 'code-review']);
    expect(ARTIFACTS.epicRound.readers).toEqual(['implement', 'code-review']);
    expect(ARTIFACTS.epicRound.summarize('open\nmore')).toBe('open');
  });

  it('summarizes a pipeline ref by the branch or commit it watches', () => {
    const summarize = (body: string): string => ARTIFACTS.pipelineRef.summarize(body);
    expect(summarize('project: a\nref: feature/PROJ-300-ship')).toBe('feature/PROJ-300-ship');
    expect(summarize('project: a\nref: feature/a\nsha: abc1234def')).toBe('feature/a at abc1234');
    expect(summarize('project: a\nref: feature/a\nproject: b\nref: feature/b\nsha: 1234567890')).toBe(
      'feature/a, feature/b at 1234567',
    );
    expect(summarize('nothing here\nsecond')).toBe('nothing here');
  });
});
