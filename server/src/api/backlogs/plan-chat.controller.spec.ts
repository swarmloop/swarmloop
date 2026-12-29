import { checkInput } from '../../core/input/check-input';
import { PlanChatController, planChatBody } from './plan-chat.controller';
import type { PlanChatService } from './plan-chat.service';

describe('PlanChatController answers', () => {
  it('sets 202 when the message is taken, and keeps the status of an answer that ended', async () => {
    const taken = { taken: true, key: 'proj-1', commandId: 'c-1', revision: 4, state: 'executing' };
    const ended = { key: 'proj-1', commandId: 'c-2', revision: 5, state: 'idle' };
    const planChat = { send: jest.fn().mockResolvedValueOnce(taken).mockResolvedValueOnce(ended) };
    const controller = new PlanChatController(planChat as unknown as PlanChatService);
    const response = { status: jest.fn() };

    expect(await controller.send('proj-1', { message: 'hi' }, response, 'ann')).toBe(taken);
    expect(response.status).toHaveBeenCalledWith(202);

    response.status.mockClear();
    expect(await controller.send('proj-1', { message: 'hi' }, response, 'ann')).toBe(ended);
    expect(response.status).not.toHaveBeenCalled();
  });
});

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
