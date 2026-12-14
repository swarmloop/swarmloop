import { checkInput } from '../../core/input/check-input';
import { overviewMessage, overviewQuery } from './range-query';

describe('overviewQuery', () => {
  it('reads a week and no offset by default and converts the strings of a query', () => {
    expect(checkInput(overviewQuery, {})).toEqual({ range: 'week', tz: 0 });
    expect(checkInput(overviewQuery, { range: '30d', tz: '-60' })).toEqual({ range: '30d', tz: -60 });
  });

  it.each([
    [{ range: 'year' }, '"range" must be one of [day, week, 30d, all]'],
    [{ range: ['day', 'week'] }, '"range" must be a string'],
    [{ tz: '1.5' }, '"tz" must be an integer'],
    [{ tz: '841' }, '"tz" must be less than or equal to 840'],
    [{ tz: 'abc' }, '"tz" must be a number'],
    [{ zone: 1 }, '"zone" is not allowed'],
  ])('refuses %j naming the field', (query, message) => {
    expect(() => checkInput(overviewQuery, query)).toThrow(message);
  });
});

describe('overviewMessage', () => {
  it('accepts a query and null, which says the socket shows no Overview any more', () => {
    expect(checkInput(overviewMessage, { range: 'day', tz: 0 })).toEqual({ range: 'day', tz: 0 });
    expect(checkInput(overviewMessage, null)).toBeNull();
  });

  it.each([
    [undefined, 'is required'],
    ['day', 'must be of type object'],
    [{ range: 'day', tz: 1.5 }, '"tz" must be an integer'],
    [{ range: 'day', tz: -841 }, '"tz" must be greater than or equal to -840'],
    [{ range: 'day', extra: true }, '"extra" is not allowed'],
  ])('refuses %j', (message, reason) => {
    expect(() => checkInput(overviewMessage, message)).toThrow(reason);
  });
});
