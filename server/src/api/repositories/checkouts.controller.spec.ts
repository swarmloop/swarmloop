import { BadRequestException } from '@nestjs/common';
import { checkInput } from '../../core/input/check-input';
import { SwarmloopError } from '../../core/errors/swarmloop-error';
import { addBody, CheckoutsController, createRepositoryBody } from './checkouts.controller';
import type { RemoteListService } from './remote-list.service';

function controller(remote: Partial<Record<keyof RemoteListService, jest.Mock>>): CheckoutsController {
  return new CheckoutsController({} as never, remote as unknown as RemoteListService);
}

describe('CheckoutsController remote routes', () => {
  it('answers a create with the accepted command and passes the key and actor on', async () => {
    const create = jest.fn().mockResolvedValue({ commandId: 'c1' });
    const body = { owner: 'acme', name: 'x' };
    await expect(controller({ create }).createRepository(body, 'ann', 'key')).resolves.toEqual({ commandId: 'c1' });
    expect(create).toHaveBeenCalledWith(body, 'key', 'ann');
  });

  it('turns a failure of the body check into a bad request', async () => {
    const create = jest.fn().mockRejectedValue(new SwarmloopError('bad body'));
    await expect(controller({ create }).createRepository({}, null)).rejects.toThrow(BadRequestException);
  });

  it('answers the list from the service and the refresh with its refreshed view', async () => {
    const view = jest.fn().mockResolvedValue('list');
    const refresh = jest.fn().mockResolvedValue('refreshed');
    const subject = controller({ view, refresh });
    await expect(subject.listRemote('ann')).resolves.toBe('list');
    await expect(subject.refreshRemote('ann')).resolves.toBe('refreshed');
    expect(refresh).toHaveBeenCalledWith('ann');
  });

  it('turns a setup failure of the list or the refresh into a bad request', async () => {
    const view = jest.fn().mockRejectedValue(new SwarmloopError('no host'));
    const refresh = jest.fn().mockRejectedValue(new SwarmloopError('no host'));
    const subject = controller({ view, refresh });
    await expect(subject.listRemote(null)).rejects.toThrow(BadRequestException);
    await expect(subject.refreshRemote(null)).rejects.toThrow(BadRequestException);
  });
});

describe('the bodies of the checkout routes', () => {
  it('accepts a name to clone and a repository to create', () => {
    expect(checkInput(addBody, { name: 'web' })).toEqual({ name: 'web' });
    const body = { host: 'github', owner: 'acme', name: 'x', public: true };
    expect(checkInput(createRepositoryBody, body)).toEqual(body);
    expect(checkInput(createRepositoryBody, { owner: 'acme', name: 'x' })).toEqual({ owner: 'acme', name: 'x' });
  });

  it.each([
    [addBody, {}, '"name" is required'],
    [addBody, { name: 3 }, '"name" must be a string'],
    [addBody, { name: 'web', path: '/' }, '"path" is not allowed'],
    [addBody, undefined, 'is required'],
    [createRepositoryBody, { name: 'x' }, '"owner" is required'],
    [createRepositoryBody, { owner: 'acme' }, '"name" is required'],
    [createRepositoryBody, { owner: 'acme', name: 'x', public: 'true' }, '"public" must be a boolean'],
    [createRepositoryBody, { owner: ['a'], name: 'x' }, '"owner" must be a string'],
    [createRepositoryBody, { owner: 'acme', name: 'x', private: true }, '"private" is not allowed'],
  ])('refuses %#, naming the field', (schema, body, message) => {
    expect(() => checkInput(schema, body)).toThrow(message);
  });
});
