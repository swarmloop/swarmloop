import { describe, expect, it } from 'vitest';
import type { FlowItem, TaskEntry } from '@contract/api';
import { flowView } from '../../../../../test/fixtures/fixtures';
import { openingTab, openQuestionCount } from './opening';

const question: FlowItem = { kind: 'question', id: 'q', label: 'Which one?', answer: '' };
const task: TaskEntry = {
  id: 't1',
  index: 1,
  title: 'One',
  files: [],
  proof: 'passes',
  depends: [],
  status: 'running',
};

describe('openingTab', () => {
  it('opens a run with an open question on Planner', () => {
    expect(openingTab(flowView({ items: [question] }), null)).toBe('planner');
  });

  it('opens a run that waits for a person on Planner', () => {
    expect(openingTab(flowView({ status: 'failed' }), null)).toBe('planner');
  });

  it('opens an epic with no open question on Subtasks', () => {
    expect(openingTab(flowView({ tasks: [task] }), null)).toBe('subtasks');
  });

  it('opens an epic with an open question on Planner', () => {
    expect(openingTab(flowView({ tasks: [task], items: [question] }), null)).toBe('planner');
  });

  it('opens any other run on Status', () => {
    expect(openingTab(flowView(), null)).toBe('status');
  });

  it('opens the tab the URL names, whatever the run needs', () => {
    expect(openingTab(flowView({ items: [question], tasks: [task] }), 'output')).toBe('output');
  });
});

describe('openQuestionCount', () => {
  it('counts the questions of the open items and not the pasted links', () => {
    const paste: FlowItem = { kind: 'paste', id: 'u', label: 'https://x', answer: '' };
    expect(openQuestionCount([question, paste, { ...question, id: 'r' }])).toBe(2);
  });
});
