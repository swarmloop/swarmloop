import { refusalLine, refusalWho, sameInput } from './same-input';

describe('refusalWho', () => {
  it('names the planner of this run at level 0, whatever is above it', () => {
    expect(refusalWho(0, 0, false)).toBe('the planner of this run');
    expect(refusalWho(0, 2, true)).toBe('the planner of this run');
  });

  it("names the epic's planner while the level is among the epics above", () => {
    expect(refusalWho(1, 1, false)).toBe("the epic's planner");
    expect(refusalWho(1, 2, true)).toBe("the epic's planner");
    expect(refusalWho(2, 2, false)).toBe("the epic's planner");
  });

  it("names the backlog's planner above the epics of a backlog's run", () => {
    expect(refusalWho(1, 0, true)).toBe("the backlog's planner");
    expect(refusalWho(2, 1, true)).toBe("the backlog's planner");
  });

  it('names the person who started the run when no epic or backlog planner is above', () => {
    expect(refusalWho(1, 0, false)).toBe('the person who started the run');
    expect(refusalWho(3, 1, false)).toBe('the person who started the run');
  });

  it('puts the words in the refusal line the run page shows', () => {
    expect(refusalLine(4, refusalWho(1, 0, false))).toBe(
      'Not started again: same input as visit 4; asked the person who started the run',
    );
  });
});

describe('sameInput', () => {
  const facts = (status: string) => ({
    step: 'checks',
    digest: 'input',
    stats: [{ id: 1, step: 'checks', attempt: 1, attemptId: 'a1', status, killReason: null }],
    starts: [{ step: 'checks', attemptId: 'a1', inputDigest: 'input' }],
    reasonCode: null,
  });

  it('reads a visit that sent work back as a finished one, as it reads a waiting one', () => {
    expect(sameInput(facts('returned'))).toEqual({ kind: 'same', visit: 1, statId: 1 });
    expect(sameInput(facts('returned'))).toEqual(sameInput(facts('waiting')));
  });
});
