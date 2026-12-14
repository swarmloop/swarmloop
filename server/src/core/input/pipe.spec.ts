import Joi from 'joi';
import { BadRequestException } from '@nestjs/common';
import { input } from './pipe';

const pipe = input(Joi.object({ title: Joi.string().required() }));
const metadata = { type: 'body' } as const;

describe('input', () => {
  it('returns the checked value', () => {
    expect(pipe.transform({ title: 'a' }, metadata)).toEqual({ title: 'a' });
  });

  it('refuses a value that fails the schema with 400 naming the field', () => {
    expect(() => pipe.transform({}, metadata)).toThrow(new BadRequestException('"title" is required'));
  });
});
