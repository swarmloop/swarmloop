import Joi from 'joi';
import { BadRequestException } from '@nestjs/common';
import { checkInput } from './check-input';

const task = Joi.object({ title: Joi.string().required(), proof: Joi.array().items(Joi.string()) });

function refusal(schema: Joi.Schema, value: unknown): string {
  try {
    checkInput(schema, value);
  } catch (error) {
    expect(error).toBeInstanceOf(BadRequestException);
    return (error as BadRequestException).message;
  }
  throw new Error('not refused');
}

describe('checkInput', () => {
  it('returns a valid value', () => {
    expect(checkInput(task, { title: 'a', proof: ['x'] })).toEqual({ title: 'a', proof: ['x'] });
  });

  it('names a string where an array is due', () => {
    expect(refusal(task, { title: 'a', proof: '' })).toBe('"proof" must be an array');
  });

  it('names a missing required field', () => {
    expect(refusal(task, {})).toBe('"title" is required');
  });

  it('names an unknown field', () => {
    expect(refusal(task, { title: 'a', goal: '' })).toBe('"goal" is not allowed');
  });

  it('lists every error, not only the first', () => {
    expect(refusal(task, { proof: '', goal: 1 })).toBe(
      '"title" is required; "proof" must be an array; "goal" is not allowed',
    );
  });

  it('names an indexed path', () => {
    expect(refusal(Joi.array().items(task), [{ title: 'a' }, { title: 'b', proof: '' }])).toBe(
      '"[1].proof" must be an array',
    );
  });

  it('converts a query string to a number', () => {
    expect(checkInput(Joi.number().integer(), '3')).toBe(3);
  });
});
