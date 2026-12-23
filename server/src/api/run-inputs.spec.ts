import type {
  AddProjectBody,
  AnswersBody,
  CreateRunBody,
  ReplayBody,
  ResumeBody,
  SkipTaskBody,
  TicketKeysBody,
} from '../contract/api';
import type { CommandInput } from '../contract/commands/command';
import { checkInput } from '../core/input/check-input';
import {
  addProjectBody,
  answersBody,
  commandBody,
  createRunBody,
  eventsQuery,
  figuresWatchMessage,
  idParam,
  logQuery,
  replayBody,
  resumeBody,
  runsQuery,
  skipTaskBody,
  stepPageParam,
  stepWatchMessage,
  ticketKeysBody,
  transcriptQuery,
} from './run-inputs';

const bodies = [
  ['TicketKeysBody', ticketKeysBody, { prompt: 'fix PROJ-1', key: 'PROJ' } satisfies TicketKeysBody],
  [
    'CreateRunBody',
    createRunBody,
    {
      key: 'PROJ-1',
      prompt: 'do it',
      path: '/work/x',
      projects: ['api'],
      phases: ['plan'],
      attachments: ['up-1'],
      expectedRevision: 0,
    } satisfies CreateRunBody,
  ],
  [
    'ReplayBody',
    replayBody,
    { prompt: 'again', phases: ['plan'], attachments: ['up-1'], expectedRevision: 3 } satisfies ReplayBody,
  ],
  ['ResumeBody', resumeBody, { prompt: 'go', expectedRevision: 2 } satisfies ResumeBody],
  [
    'AnswersBody',
    answersBody,
    { answers: [{ kind: 'question', id: 'q1', body: '' }], expectedRevision: 1 } satisfies AnswersBody,
  ],
  ['AddProjectBody', addProjectBody, { name: 'api', expectedRevision: 1 } satisfies AddProjectBody],
  ['SkipTaskBody', skipTaskBody, { taskId: 't1', expectedRevision: 1 } satisfies SkipTaskBody],
  ['CommandInput', commandBody, { expectedRevision: 4 } satisfies CommandInput],
] as const;

describe('run route inputs', () => {
  describe.each(bodies)('%s', (_name, schema, full) => {
    it('passes a full value', () => {
      expect(checkInput(schema, full)).toEqual(full);
    });

    it('refuses an unknown field, naming it', () => {
      expect(() => checkInput(schema, { ...full, extra: 1 })).toThrow('"extra" is not allowed');
    });

    it('refuses an expectedRevision that is not a count', () => {
      expect(() => checkInput(schema, { ...full, expectedRevision: 1.5 })).toThrow('"expectedRevision"');
    });
  });

  it('refuses a string where an array is due, naming the field', () => {
    expect(() => checkInput(createRunBody, { projects: 'api' })).toThrow('"projects" must be an array');
    expect(() => checkInput(createRunBody, { phases: 'plan' })).toThrow('"phases" must be an array');
    expect(() => checkInput(replayBody, { phases: 'plan' })).toThrow('"phases" must be an array');
    expect(() => checkInput(answersBody, { answers: 'x' })).toThrow('"answers" must be an array');
  });

  it('refuses a missing required field, naming it', () => {
    expect(() => checkInput(ticketKeysBody, {})).toThrow('"prompt" is required');
  });

  it.each([
    ['ticketKeysBody', ticketKeysBody],
    ['createRunBody', createRunBody],
    ['replayBody', replayBody],
    ['answersBody', answersBody],
    ['addProjectBody', addProjectBody],
    ['skipTaskBody', skipTaskBody],
  ])('refuses an absent %s, naming it', (_name, schema) => {
    expect(() => checkInput(schema, undefined)).toThrow('"value" is required');
  });

  it('lets stop, remove, rebase and resume come without a body', () => {
    expect(checkInput(commandBody, undefined)).toBeUndefined();
    expect(checkInput(resumeBody, undefined)).toBeUndefined();
  });

  describe('the runs list query', () => {
    it('passes every filter, and empty outcome and ended', () => {
      const query = { part: 'done', q: 'x', cursor: 'c', backlog: 'core', outcome: 'failed', ended: '..' };
      expect(checkInput(runsQuery, query)).toEqual(query);
      expect(checkInput(runsQuery, { outcome: '', ended: '' })).toEqual({ outcome: '', ended: '' });
      expect(checkInput(runsQuery, { part: 'whatever' })).toEqual({ part: 'whatever' });
    });

    it('refuses a value given twice, an unknown outcome and an unreadable ended', () => {
      expect(() => checkInput(runsQuery, { q: ['a', 'b'] })).toThrow('"q" must be a string');
      expect(() => checkInput(runsQuery, { outcome: ['merged', 'failed'] })).toThrow('"outcome" must be a string');
      expect(() => checkInput(runsQuery, { outcome: 'done' })).toThrow('"outcome" must be one of merged');
      expect(() => checkInput(runsQuery, { ended: 'x..y' })).toThrow('"ended" must be two dates');
      expect(() => checkInput(runsQuery, { other: '1' })).toThrow('"other" is not allowed');
    });
  });

  describe.each([
    ['events', eventsQuery, { step: 'commit', after: '4', limit: '50' }, ['after', 'limit']],
    ['log', logQuery, { attempt: 'a-1', before: '4', size: '50', command: '0', messages: '1' }, ['before', 'size']],
    ['transcript', transcriptQuery, { attempt: 'a-1', before: '4', after: '1', limit: '5' }, ['before', 'after']],
  ] as const)('the %s query', (_name, schema, full, counts) => {
    it('passes a full value', () => {
      expect(checkInput(schema, full)).toEqual(full);
    });

    it.each(counts)('refuses a %s that is not a count, an array and an unknown key', (field) => {
      expect(() => checkInput(schema, { [field]: 'many' })).toThrow(`"${field}"`);
      expect(() => checkInput(schema, { [field]: '-1' })).toThrow(`"${field}"`);
      expect(() => checkInput(schema, { [field]: ['1', '2'] })).toThrow(`"${field}"`);
      expect(() => checkInput(schema, { other: '1' })).toThrow('"other" is not allowed');
    });
  });

  describe('the route parameters', () => {
    it('converts a call id and refuses one that is not a whole number', () => {
      expect(checkInput(idParam, '7')).toBe(7);
      expect(() => checkInput(idParam, 'x')).toThrow('must be a number');
      expect(() => checkInput(idParam, '1.5')).toThrow('must be an integer');
    });

    it('accepts a step and a code-review step and refuses another word', () => {
      expect(checkInput(stepPageParam, 'implement')).toBe('implement');
      expect(checkInput(stepPageParam, 'code-review-security')).toBe('code-review-security');
      expect(() => checkInput(stepPageParam, 'nope')).toThrow('must be a step of a run');
    });
  });

  describe('the watch messages that repeat a route', () => {
    it('takes a step watch only for a step the step route takes', () => {
      expect(checkInput(stepWatchMessage, [{ key: 'PROJ-1', step: 'implement' }])).toEqual([
        { key: 'PROJ-1', step: 'implement' },
      ]);
      expect(() => checkInput(stepWatchMessage, [{ key: 'PROJ-1', step: '__proto__' }])).toThrow(
        'must be a step of a run',
      );
      expect(() => checkInput(stepWatchMessage, [{ key: 'PROJ-1', step: 'constructor' }])).toThrow(
        'must be a step of a run',
      );
    });

    it('takes a figures watch only for a time zone offset the figures route takes', () => {
      expect(checkInput(figuresWatchMessage, { tz: -120 })).toEqual({ tz: -120 });
      expect(checkInput(figuresWatchMessage, null)).toBeNull();
      expect(() => checkInput(figuresWatchMessage, { tz: 1_000_000 })).toThrow('"tz"');
    });
  });
});
