import { describe, expect, it } from 'vitest';
import {
  backlogChatPath,
  backlogTabOf,
  historyPath,
  historyVisitOf,
  runPath,
  runViewOf,
  settingsPath,
  settingsSectionOf,
  tabOf,
  tabWords,
} from './view-paths';

const none = { step: null, attempt: null, check: null };

describe('run paths', () => {
  it('writes each part in order', () => {
    expect(runPath('k')).toBe('/runs/k');
    expect(runPath('k', { step: 'implement' })).toBe('/runs/k/implement');
    expect(runPath('k', { step: 'implement', attempt: 2 })).toBe('/runs/k/implement/2');
    expect(runPath('k', { step: 'code-review-a', attempt: 1, check: 'Tests' })).toBe('/runs/k/code-review-a/1/Tests');
  });

  it('drops a part given without the part before it', () => {
    expect(runPath('k', { attempt: 2 })).toBe('/runs/k');
    expect(runPath('k', { check: 'x' })).toBe('/runs/k');
    expect(runPath('k', { step: 'plan', check: 'x' })).toBe('/runs/k/plan');
  });

  it('round-trips with names that need encoding', () => {
    const view = { step: 'code-review-a b', attempt: 3, check: 'a b/c' };
    const path = runPath('k/1 x', view);
    expect(path).toBe('/runs/k%2F1%20x/code-review-a%20b/3/a%20b%2Fc');
    expect(runViewOf(path)).toEqual(view);
  });

  it('gives null for the parts a path does not name', () => {
    expect(runViewOf('/runs/k')).toEqual(none);
    expect(runViewOf('/runs/k/plan')).toEqual({ step: 'plan', attempt: null, check: null });
    expect(runViewOf('/runs/k/plan/x/check')).toEqual({ step: 'plan', attempt: null, check: null });
    expect(runViewOf('/backlogs/k/plan')).toEqual(none);
  });

  it('does not read history as a step', () => {
    expect(runViewOf('/runs/k/history')).toEqual(none);
    expect(runViewOf('/runs/k/history/implement/2')).toEqual(none);
  });
});

describe('malformed paths', () => {
  it('keeps a segment with a bare % as written', () => {
    expect(runViewOf('/runs/k/100%')).toEqual({ step: '100%', attempt: null, check: null });
  });
});

describe('history paths', () => {
  it('round-trips a visit', () => {
    const path = historyPath('k', { step: 'code-review-a b', attempt: 2 });
    expect(path).toBe('/runs/k/history/code-review-a%20b/2');
    expect(historyVisitOf(path)).toEqual({ step: 'code-review-a b', attempt: 2 });
  });

  it('writes the bare history and reads no visit from it', () => {
    expect(historyPath('k')).toBe('/runs/k/history');
    expect(historyVisitOf('/runs/k/history')).toBeNull();
  });

  it('needs a step and a numeric attempt', () => {
    expect(historyVisitOf('/runs/k/history/implement')).toBeNull();
    expect(historyVisitOf('/runs/k/history/implement/x')).toBeNull();
    expect(historyVisitOf('/runs/k/implement/2')).toBeNull();
  });
});

describe('backlog tab paths', () => {
  it('round-trips a name with spaces and slashes through the chat path', () => {
    const path = backlogChatPath('a b/c');
    expect(path).toBe('/backlogs/a%20b%2Fc/chat');
    expect(backlogTabOf(path)).toBe('chat');
  });

  it('names the tasks tab for the backlog path and for an unknown segment', () => {
    expect(backlogTabOf('/backlogs/x')).toBe('tasks');
    expect(backlogTabOf('/backlogs/x/other')).toBe('tasks');
    expect(backlogTabOf('/runs/x/chat')).toBe('tasks');
  });
});

describe('settings paths', () => {
  it('writes the section when given', () => {
    expect(settingsPath()).toBe('/settings');
    expect(settingsPath('api-tokens')).toBe('/settings/api-tokens');
    expect(settingsSectionOf('/settings/api-tokens')).toBe('api-tokens');
  });

  it('gives null without a section', () => {
    expect(settingsSectionOf('/settings')).toBeNull();
    expect(settingsSectionOf('/runs/k')).toBeNull();
  });
});

describe('run tab word', () => {
  it('reads each tab from the tab word and writes it back', () => {
    for (const tab of ['subtasks', 'status', 'output', 'planner', 'brief'] as const) {
      expect(tabOf(new URLSearchParams(tabWords(tab)))).toBe(tab);
    }
  });

  it('reads no tab for a missing or an unknown word', () => {
    expect(tabOf(new URLSearchParams())).toBeNull();
    expect(tabOf(new URLSearchParams('tab=history'))).toBeNull();
  });

  it('is kept apart from the step, attempt and check path words', () => {
    expect(runViewOf('/runs/k/implement/2/Tests')).toEqual({ step: 'implement', attempt: 2, check: 'Tests' });
    expect(tabOf(new URLSearchParams('tab=output&other=1'))).toBe('output');
  });
});
