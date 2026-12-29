import { describe, expect, it } from 'vitest';
import { panelOf, panelWords } from './panel-url';

const words = (query: string): URLSearchParams => new URLSearchParams(query);

describe('panelOf', () => {
  it('reads the planner with a task', () => {
    expect(panelOf(words('planner=&about=t-1'))).toEqual({ kind: 'planner', about: 't-1' });
  });

  it('reads an empty planner word with no task', () => {
    expect(panelOf(words('planner='))).toEqual({ kind: 'planner', about: null });
  });

  it('opens the planner for any planner word and does not keep a name in it', () => {
    expect(panelOf(words('planner=main&about=t-1'))).toEqual({ kind: 'planner', about: 't-1' });
    expect(panelOf(words('planner=other-backlog'))).toEqual({ kind: 'planner', about: null });
  });

  it('gives null when no panel word is there, and about alone is no panel', () => {
    expect(panelOf(words(''))).toBeNull();
    expect(panelOf(words('about=t-1'))).toBeNull();
  });

  it('knows no brief word: the brief is a tab of the run page', () => {
    expect(panelOf(words('brief=run-1'))).toBeNull();
    expect(panelOf(words('brief=run-1&planner='))).toEqual({ kind: 'planner', about: null });
  });
});

describe('panelWords', () => {
  it('writes the planner word empty, so the panel is written planner=', () => {
    expect(panelWords({ kind: 'planner', about: 't-1' })).toEqual({ planner: '', about: 't-1' });
    expect(panelWords(null)).toEqual({ planner: null, about: null });
  });

  it('round-trips every panel through the words', () => {
    for (const panel of [{ kind: 'planner', about: 't-1' }, { kind: 'planner', about: null }, null] as const) {
      const query = new URLSearchParams();
      for (const [word, value] of Object.entries(panelWords(panel))) {
        if (value !== null) query.set(word, value);
      }
      expect(panelOf(query)).toEqual(panel);
    }
  });
});
