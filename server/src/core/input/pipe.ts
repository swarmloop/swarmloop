import type { PipeTransform } from '@nestjs/common';
import type Joi from 'joi';
import { checkInput } from './check-input';

/** A Nest pipe that checks a body, a query, a route parameter or a socket message against its schema. */
export function input(schema: Joi.Schema): PipeTransform {
  return { transform: (value: unknown): unknown => checkInput<unknown>(schema, value) };
}
