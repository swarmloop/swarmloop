import { checkInput } from '../../core/input/check-input';
import { planChatBody } from './plan-chat.controller';

describe('the body of a plan chat message', () => {
  it('accepts a message with attachment ids', () => {
    expect(checkInput(planChatBody, { message: 'hi', attachments: ['u1'] })).toEqual({
      message: 'hi',
      attachments: ['u1'],
    });
  });

  it.each([
    [{}, '"message" is required'],
    [{ message: 4 }, '"message" must be a string'],
    [{ message: 'hi', attachments: 'u1' }, '"attachments" must be an array'],
    [{ message: 'hi', attachments: [1] }, '"attachments[0]" must be a string'],
    [{ message: 'hi', text: 'x' }, '"text" is not allowed'],
    [undefined, 'is required'],
  ])('refuses %j, naming the field', (body, message) => {
    expect(() => checkInput(planChatBody, body)).toThrow(message);
  });
});
