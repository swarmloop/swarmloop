import { BadRequestException } from '@nestjs/common';
import type Joi from 'joi';

/** The one door for input from outside: returns the converted value, or refuses with the field named. */
export function checkInput<T>(schema: Joi.Schema, value: unknown): T {
  const { error, value: checked } = schema.validate(value, {
    abortEarly: false,
    allowUnknown: false,
    convert: true,
    presence: 'optional',
  }) as { error?: Joi.ValidationError; value: T };
  if (error) throw new BadRequestException(error.details.map((detail) => detail.message).join('; '));
  return checked;
}
