import { describe, expect, it } from 'vitest';
import { pickedOf, statsChoicesOf } from './words';

describe('statsChoicesOf', () => {
  it('reads each missing or unknown word as its default', () => {
    const choices = statsChoicesOf(
      new URLSearchParams('range=90d&figure=nope&spend=zzz&back=x&sort=bad&order=up&at=2026-1'),
      '',
    );

    expect(choices).toEqual({
      range: '30d',
      figure: 'spent',
      spend: 'step',
      back: 'who',
      at: null,
      sort: 'cost',
      order: 'desc',
    });
  });

  it('reads a picked day only when the calendar has it, and an hour only from 00 to 23', () => {
    expect(statsChoicesOf(new URLSearchParams('at=2026-02-30'), '').at).toBeNull();
    expect(statsChoicesOf(new URLSearchParams('range=1d&at=24'), '').at).toBeNull();
    expect(statsChoicesOf(new URLSearchParams('range=1d&at=23'), '').at).toBe('23');
  });

  it('reads an hour only for the 1 day range, and a day only for the others', () => {
    expect(statsChoicesOf(new URLSearchParams('range=1d&at=2026-11-05'), '').at).toBeNull();
    expect(statsChoicesOf(new URLSearchParams('range=7d&at=12'), '').at).toBeNull();
    expect(statsChoicesOf(new URLSearchParams('range=7d&at=2026-11-05'), '').at).toBe('2026-11-05');
  });

  it('shows Server stalls for the statistics anchor when no figure word is valid', () => {
    expect(statsChoicesOf(new URLSearchParams(), '#statistics').figure).toBe('stalls');
    expect(statsChoicesOf(new URLSearchParams('figure=tasks'), '#statistics').figure).toBe('tasks');
  });

  it('reads the words it knows', () => {
    const choices = statsChoicesOf(
      new URLSearchParams('range=all&figure=epics&spend=model&back=ci&at=2026-11-14&sort=time&order=asc'),
      '',
    );

    expect(choices).toMatchObject({
      range: 'all',
      figure: 'epics',
      spend: 'model',
      back: 'ci',
      at: '2026-11-14',
      sort: 'time',
      order: 'asc',
    });
  });
});

describe('pickedOf', () => {
  it('picks the day of a bar of a pickable figure, as epics for the Epics figure and tasks otherwise', () => {
    const base = statsChoicesOf(new URLSearchParams('at=2026-11-28'), '');

    expect(pickedOf({ ...base, figure: 'tasks' })).toEqual({ key: '2026-11-28', unit: 'tasks' });
    expect(pickedOf({ ...base, figure: 'epics' })).toEqual({ key: '2026-11-28', unit: 'epics' });
    expect(pickedOf({ ...base, figure: 'task-cost' })).toEqual({ key: '2026-11-28', unit: 'tasks' });
  });

  it('picks nothing for a figure that cannot be picked, or without a pick', () => {
    const base = statsChoicesOf(new URLSearchParams('at=2026-11-14'), '');

    expect(pickedOf({ ...base, figure: 'spent' })).toBeNull();
    expect(pickedOf({ ...base, figure: 'tasks', at: null })).toBeNull();
  });
});
