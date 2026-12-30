import type Joi from 'joi';
import type { MergeMode } from '../../contract/backlog/backlog';
import type {
  AddItemBody,
  AddRepositoryBody,
  AddRequirementsBody,
  AddTaskBody,
  ChangeTaskBody,
  CloseRequirementBody,
  CreateBacklogBody,
  EndDecisionBody,
  MoveItemBody,
  MoveMilestoneBody,
  ProposeMilestoneBody,
  RecordDecisionBody,
  RepositoryAccessBody,
} from '../../contract/commands/backlog-actions';
import { checkInput } from './check-input';
import {
  MERGE_MODES,
  addItemBody,
  addRepositoryBody,
  addRequirementsBody,
  addTaskBody,
  addTasksBody,
  changeTaskBody,
  changeTaskFields,
  closeRequirementBody,
  createBacklogBody,
  endDecisionBody,
  moveItemBody,
  milestoneNumber,
  moveMilestoneBody,
  position,
  proposeMilestoneBody,
  recordDecisionBody,
  repositoryAccessBody,
  requirementRef,
  revision,
  taskSlug,
} from './backlog-inputs';

const create: CreateBacklogBody = { name: 'swarmloop', repositories: ['a'], readOnly: ['a'], mergeMode: 'green' };
const propose: ProposeMilestoneBody = { title: 'T', goal: 'G' };
const move: MoveMilestoneBody = { after: 2 };
const requirements: AddRequirementsBody = { texts: ['one'] };
const repository: AddRepositoryBody = { repository: 'a', readOnly: true };
const access: RepositoryAccessBody = { repository: 'a', readOnly: false };
const decision: RecordDecisionBody = { text: 'why', milestone: 1, replaces: [2] };
const endDecision: EndDecisionBody = { decision: 1, andOlder: true, reason: 'superseded' };
const close: CloseRequirementBody = { evidence: 'spec' };
const task: Required<AddTaskBody> = {
  id: 'a',
  title: 'T',
  description: 'D',
  repositories: ['r'],
  covers: ['c'],
  depends: ['b'],
  files: ['f'],
  proof: ['p'],
  manual: false,
  fixesMain: null,
  tunesChecks: 'r',
  milestone: 1,
  attachments: ['u'],
};
const change: Required<ChangeTaskBody> = {
  title: 'T',
  description: 'D',
  repositories: ['r'],
  covers: ['c'],
  depends: ['b'],
  files: ['f'],
  proof: ['p'],
  milestone: null,
  attachments: ['u'],
  expectedRevision: 3,
  position: 0,
};
const item: AddItemBody = { id: 'a', title: 'T', description: 'D' };
const moveItem: MoveItemBody = { milestone: 2 };

function refusal(schema: Joi.Schema, value: unknown): string {
  try {
    checkInput(schema, value);
  } catch (error) {
    return (error as Error).message;
  }
  throw new Error('not refused');
}

interface Case {
  name: string;
  schema: Joi.Schema;
  full: object;
  required?: string;
  array?: string;
  /** A task is an item of a list, not a body: an absent one is the list's to refuse. */
  item?: true;
}

const cases: Case[] = [
  { name: 'createBacklogBody', schema: createBacklogBody, full: create, required: 'name', array: 'repositories' },
  { name: 'proposeMilestoneBody', schema: proposeMilestoneBody, full: propose, required: 'title' },
  { name: 'moveMilestoneBody', schema: moveMilestoneBody, full: move, required: 'after' },
  { name: 'addRequirementsBody', schema: addRequirementsBody, full: requirements, required: 'texts', array: 'texts' },
  { name: 'addRepositoryBody', schema: addRepositoryBody, full: repository, required: 'repository' },
  { name: 'repositoryAccessBody', schema: repositoryAccessBody, full: access, required: 'repository' },
  { name: 'recordDecisionBody', schema: recordDecisionBody, full: decision, required: 'text' },
  { name: 'endDecisionBody', schema: endDecisionBody, full: endDecision, required: 'decision' },
  { name: 'closeRequirementBody', schema: closeRequirementBody, full: close, required: 'evidence' },
  { name: 'addTaskBody', schema: addTaskBody, full: task, required: 'title', array: 'proof', item: true },
  { name: 'changeTaskBody', schema: changeTaskBody, full: change, array: 'proof' },
  { name: 'addItemBody', schema: addItemBody, full: item, required: 'id' },
  { name: 'moveItemBody', schema: moveItemBody, full: moveItem, required: 'milestone' },
];

describe.each(cases)('$name', ({ schema, full, required, array, item }) => {
  it('accepts a full value of its contract type', () => {
    expect(checkInput(schema, full)).toEqual(full);
  });

  it('refuses an unknown field and names it', () => {
    expect(refusal(schema, { ...full, extra: 1 })).toBe('"extra" is not allowed');
  });

  if (!item) {
    it('refuses an absent body and names it', () => {
      expect(refusal(schema, undefined)).toBe('"value" is required');
    });
  }

  if (required) {
    it('refuses a missing required field and names it', () => {
      const { [required]: _gone, ...rest } = full as Record<string, unknown>;
      expect(refusal(schema, rest)).toBe(`"${required}" is required`);
    });
  }

  if (array) {
    it('refuses a string where an array is due and names the field', () => {
      const { readOnly: _names, ...rest } = full as Record<string, unknown>;
      expect(refusal(schema, { ...rest, [array]: '' })).toBe(`"${array}" must be an array`);
    });
  }
});

describe('backlog input rules', () => {
  it('checks the field schemas of the targets', () => {
    expect(refusal(taskSlug, '')).toBe('"value" is not allowed to be empty');
    expect(refusal(requirementRef, '')).toBe('"value" is not allowed to be empty');
    expect(refusal(milestoneNumber, 0)).toBe('"value" must be greater than or equal to 1');
    expect(refusal(revision, -1)).toBe('"value" must be greater than or equal to 0');
    expect(refusal(position, 1.5)).toBe('"value" must be an integer');
    expect(checkInput(position, '2')).toBe(2);
  });

  it('keeps the fields of a task change in changeTaskFields', () => {
    expect(Object.keys(changeTaskFields).sort()).toEqual(
      Object.keys(change)
        .filter((k) => k !== 'expectedRevision')
        .sort(),
    );
  });

  it('accepts an empty goal and refuses a missing one', () => {
    expect(checkInput(proposeMilestoneBody, { title: 'T', goal: '' })).toEqual({ title: 'T', goal: '' });
    expect(refusal(proposeMilestoneBody, { title: 'T' })).toBe('"goal" is required');
  });

  it('refuses a blank text', () => {
    expect(refusal(recordDecisionBody, { text: '  ' })).toBe('"text" is not allowed to be empty');
  });

  it('accepts a decision of 400 characters and refuses one of 401, and refuses a replaced id that is not positive', () => {
    expect(checkInput(recordDecisionBody, { text: 'x'.repeat(400) })).toEqual({ text: 'x'.repeat(400) });
    expect(refusal(recordDecisionBody, { text: 'x'.repeat(401) })).toBe(
      '"text" length must be less than or equal to 400 characters long',
    );
    expect(refusal(recordDecisionBody, { text: 'x', replaces: [0] })).toBe(
      '"replaces[0]" must be greater than or equal to 1',
    );
  });

  it('refuses an absent list of tasks', () => {
    expect(refusal(addTasksBody, undefined)).toBe('"value" is required');
  });

  it('refuses an empty list of tasks and names the field of a bad second task', () => {
    expect(refusal(addTasksBody, [])).toBe('"value" must contain at least 1 items');
    expect(refusal(addTasksBody, [task, { ...task, proof: '' }])).toBe('"[1].proof" must be an array');
  });

  it('refuses a bad backlog name and a bad merge mode', () => {
    expect(refusal(createBacklogBody, { ...create, name: '-x' })).toContain('"name" with value "-x" fails to match');
    expect(refusal(createBacklogBody, { ...create, mergeMode: 'fast' })).toBe('"mergeMode" must be one of [green, ok]');
  });

  it('keeps the merge modes equal to MergeMode', () => {
    const modes: Record<MergeMode, true> = { green: true, ok: true };
    expect([...MERGE_MODES].sort()).toEqual(Object.keys(modes).sort());
  });
});

describe('backlog access rules', () => {
  it('refuses a read-only name that the backlog does not hold', () => {
    expect(refusal(createBacklogBody, { ...create, readOnly: ['docs'] })).toContain('readOnly[0]');
  });

  it('accepts the bodies without the access field, which mean written', () => {
    const { readOnly: _none, ...backlog } = create;
    const { readOnly: _written, ...added } = repository;
    expect(checkInput(createBacklogBody, backlog)).toEqual(backlog);
    expect(checkInput(addRepositoryBody, { repository: 'a' })).toEqual(added);
  });

  it('refuses an access that is not a boolean and names it', () => {
    expect(refusal(repositoryAccessBody, { repository: 'a', readOnly: 'yes' })).toBe('"readOnly" must be a boolean');
  });
});

describe('addTaskBody and the tuning field', () => {
  it('refuses the removed fixesFlaky field and names it', () => {
    expect(refusal(addTaskBody, { ...task, fixesFlaky: 'x' })).toBe('"fixesFlaky" is not allowed');
  });
});
