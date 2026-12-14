import type { ArgumentsHost } from '@nestjs/common';
import Joi from 'joi';
import { checkInput } from '../../core/input/check-input';
import { overviewMessage } from '../overview/range-query';
import { InputRefusal } from './input-refusal';

/** Runs `message` through the schema as the gateway's pipe does, and gives the filter's answer to the sender. */
function answerTo(schema: Joi.Schema, message: unknown): { sender: unknown[][] } {
  const sender: unknown[][] = [];
  const host = {
    switchToWs: () => ({ getClient: () => ({ emit: (...args: unknown[]) => sender.push(args) }) }),
  } as unknown as ArgumentsHost;
  try {
    checkInput(schema, message);
  } catch (refusal) {
    new InputRefusal().catch(refusal as never, host);
  }
  return { sender };
}

describe('InputRefusal', () => {
  it('answers a refused watch message to its sender as an exception with the door words', () => {
    const { sender } = answerTo(Joi.string().min(1).required(), '');
    expect(sender).toEqual([['exception', { status: 400, message: '"value" is not allowed to be empty' }]]);
  });

  it('answers a refused overview message naming the field', () => {
    const { sender } = answerTo(overviewMessage, { range: 'year', tz: 0 });
    expect(sender).toEqual([['exception', { status: 400, message: '"range" must be one of [day, week, 30d, all]' }]]);
  });

  it('answers a missing overview message, and nothing for a message the door accepts', () => {
    expect(answerTo(overviewMessage, undefined).sender).toEqual([
      ['exception', { status: 400, message: '"value" is required' }],
    ]);
    expect(answerTo(overviewMessage, null).sender).toEqual([]);
  });
});
