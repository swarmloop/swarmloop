import { describe, expect, it } from 'vitest';
import {
  backlogChatPath,
  backlogTabOf,
  reportOf,
  reportPath,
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
});

describe('malformed paths', () => {
  it('keeps a segment with a bare % as written', () => {
    expect(runViewOf('/runs/k/100%')).toEqual({ step: '100%', attempt: null, check: null });
  });
});

describe('report paths', () => {
  it("builds and reads the path of a run's newest report and of one report", () => {
    expect(reportPath('k')).toBe('/runs/k/reports');
    expect(reportOf('/runs/k/reports')).toBe('newest');
    const at = { attempt: 4, repo: 'org/web', index: 2 };
    expect(reportPath('k', at)).toBe('/runs/k/reports/4/org%2Fweb/2');
    expect(reportOf(reportPath('k', at))).toEqual(at);
  });

  it('reads a malformed report path as none', () => {
    expect(reportOf('/runs/k')).toBeNull();
    expect(reportOf('/runs/k/implement/2')).toBeNull();
    expect(reportOf('/backlogs/k/reports')).toBeNull();
    expect(reportOf('/runs/k/reports/x/web/1')).toBeNull();
    expect(reportOf('/runs/k/reports/1/web')).toBeNull();
    expect(reportOf('/runs/k/reports/1/web/y')).toBeNull();
    expect(reportOf('/runs/k/reports/1/web/1/extra')).toBeNull();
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
