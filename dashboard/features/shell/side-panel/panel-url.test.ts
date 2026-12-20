import { describe, expect, it } from 'vitest';
import { panelOf, panelWords } from './panel-url';

const words = (query: string): URLSearchParams => new URLSearchParams(query);

describe('panelOf', () => {
  it('reads the planner with a backlog and a task', () => {
    expect(panelOf(words('planner=main&about=t-1'))).toEqual({ kind: 'planner', backlog: 'main', about: 't-1' });
  });

  it('reads an empty planner word as the default backlog', () => {
    expect(panelOf(words('planner='))).toEqual({ kind: 'planner', backlog: null, about: null });
  });

  it('gives null when no panel word is there, and about alone is no panel', () => {
    expect(panelOf(words(''))).toBeNull();
    expect(panelOf(words('about=t-1'))).toBeNull();
  });

  it('knows no brief word: the brief is a tab of the run page', () => {
    expect(panelOf(words('brief=run-1'))).toBeNull();
    expect(panelOf(words('brief=run-1&planner=main'))).toEqual({ kind: 'planner', backlog: 'main', about: null });
  });
});

describe('panelWords', () => {
  it('round-trips every panel through the words', () => {
    for (const panel of [
      { kind: 'planner', backlog: 'main', about: 't-1' },
      { kind: 'planner', backlog: null, about: null },
      null,
    ] as const) {
      const query = new URLSearchParams();
      for (const [word, value] of Object.entries(panelWords(panel))) {
        if (value !== null) query.set(word, value);
      }
      expect(panelOf(query)).toEqual(panel);
    }
  });
});
