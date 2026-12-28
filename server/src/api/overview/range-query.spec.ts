import { checkInput } from '../../core/input/check-input';
import { overviewMessage, overviewQuery } from './range-query';

describe('overviewQuery', () => {
  it('reads no offset by default and converts the strings of a query', () => {
    expect(checkInput(overviewQuery, {})).toEqual({ tz: 0 });
    expect(checkInput(overviewQuery, { tz: '-60' })).toEqual({ tz: -60 });
  });

  it.each([
    [{ range: 'week' }, '"range" is not allowed'],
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
    expect(checkInput(overviewMessage, { tz: 0 })).toEqual({ tz: 0 });
    expect(checkInput(overviewMessage, null)).toBeNull();
  });

  it.each([
    [undefined, 'is required'],
    ['day', 'must be of type object'],
    [{ tz: 1.5 }, '"tz" must be an integer'],
    [{ tz: -841 }, '"tz" must be greater than or equal to -840'],
    [{ tz: 0, extra: true }, '"extra" is not allowed'],
  ])('refuses %j', (message, reason) => {
    expect(() => checkInput(overviewMessage, message)).toThrow(reason);
  });
});
