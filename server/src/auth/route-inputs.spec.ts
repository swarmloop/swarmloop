import type Joi from 'joi';
import type { CreateTokenBody, SetRoleBody, UseTokenBody } from '../contract/people/people';
import { checkInput } from '../core/input/check-input';
import {
  applicationBody,
  callbackQuery,
  connectionFieldsBody,
  createTokenBody,
  createdQuery,
  nameParam,
  nextQuery,
  orgQuery,
  setRoleBody,
  signInCodeBody,
  tokenIdParam,
  tokenSignInBody,
  useTokenBody,
} from './route-inputs';

const create: CreateTokenBody = { name: 'laptop', expiresInDays: 30 };
const use: UseTokenBody = { name: 'laptop', expiresInDays: null, value: 'v'.repeat(40) };
const role: SetRoleBody = { role: 'admin' };

function refusal(schema: Joi.Schema, value: unknown): string {
  try {
    checkInput(schema, value);
  } catch (error) {
    return (error as Error).message;
  }
  throw new Error('not refused');
}

interface Case {
  name: string;
  schema: Joi.Schema;
  full: object;
  required?: string;
  wrong: Record<string, unknown>;
  message: string;
}

const cases: Case[] = [
  {
    name: 'createTokenBody',
    schema: createTokenBody,
    full: create,
    required: 'name',
    wrong: { name: 5 },
    message: '"name" must be a string',
  },
  {
    name: 'useTokenBody',
    schema: useTokenBody,
    full: use,
    required: 'value',
    wrong: { value: 5 },
    message: '"value" must be a string',
  },
  {
    name: 'setRoleBody',
    schema: setRoleBody,
    full: role,
    required: 'role',
    wrong: { role: 'owner' },
    message: '"role" must be one of [member, admin]',
  },
  {
    name: 'applicationBody',
    schema: applicationBody,
    full: { clientId: 'id', clientSecret: 'secret' },
    required: 'clientSecret',
    wrong: { clientId: 5 },
    message: '"clientId" must be a string',
  },
  {
    name: 'tokenSignInBody',
    schema: tokenSignInBody,
    full: { token: 't', next: '/runs' },
    required: 'token',
    wrong: { next: 5 },
    message: '"next" must be a string',
  },
  {
    name: 'connectionFieldsBody',
    schema: connectionFieldsBody,
    full: { fields: { KEY: 'v' } },
    wrong: { fields: 'x' },
    message: '"fields" must be of type object',
  },
  {
    name: 'signInCodeBody',
    schema: signInCodeBody,
    full: { code: '123' },
    wrong: { code: 5 },
    message: '"code" must be a string',
  },
  {
    name: 'orgQuery',
    schema: orgQuery,
    full: { org: 'acme' },
    wrong: { org: ['a', 'b'] },
    message: '"org" must be a string',
  },
  {
    name: 'nextQuery',
    schema: nextQuery,
    full: { next: '/runs' },
    wrong: { next: ['a'] },
    message: '"next" must be a string',
  },
  {
    name: 'createdQuery',
    schema: createdQuery,
    full: { code: 'c', state: 's' },
    wrong: { state: ['a'] },
    message: '"state" must be a string',
  },
  {
    name: 'callbackQuery',
    schema: callbackQuery,
    full: { code: 'c', state: 's', installation_id: '7', setup_action: 'install' },
    wrong: { installation_id: ['1'] },
    message: '"installation_id" must be a string',
  },
];

describe.each(cases)('$name', ({ schema, full, required, wrong, message }) => {
  it('accepts a full value of its contract type', () => {
    expect(checkInput(schema, full)).toEqual(full);
  });

  it('refuses an unknown field and names it', () => {
    expect(refusal(schema, { ...full, extra: 1 })).toBe('"extra" is not allowed');
  });

  it('refuses a wrong type and names the field', () => {
    expect(refusal(schema, { ...full, ...wrong })).toBe(message);
  });

  if (required) {
    it('refuses a missing required field and names it', () => {
      const { [required]: _gone, ...rest } = full as Record<string, unknown>;
      expect(refusal(schema, rest)).toBe(`"${required}" is required`);
    });
  }
});

describe('auth input rules', () => {
  it.each([
    ['createTokenBody', createTokenBody],
    ['useTokenBody', useTokenBody],
    ['setRoleBody', setRoleBody],
    ['applicationBody', applicationBody],
    ['tokenSignInBody', tokenSignInBody],
  ])('refuses an absent %s, naming it', (_name, schema) => {
    expect(refusal(schema, undefined)).toBe('"value" is required');
  });

  it('trims a token name and refuses a blank one', () => {
    expect(checkInput(createTokenBody, { ...create, name: ' laptop ' })).toEqual(create);
    expect(refusal(createTokenBody, { ...create, name: '  ' })).toBe('"name" is not allowed to be empty');
  });

  it('accepts a lifetime of 30, 90 or null and refuses 7 and a missing one', () => {
    for (const expiresInDays of [30, 90, null]) {
      expect(checkInput(createTokenBody, { name: 'a', expiresInDays })).toEqual({ name: 'a', expiresInDays });
    }
    expect(refusal(createTokenBody, { name: 'a', expiresInDays: 7 })).toBe(
      '"expiresInDays" must be one of [30, 90, null]',
    );
    expect(refusal(createTokenBody, { name: 'a' })).toBe('"expiresInDays" is required');
  });

  it('accepts the keys a code host sends on the callback, a denied login included, and refuses another', () => {
    const denied = { state: 's', error: 'access_denied', error_description: 'The user denied', error_uri: 'https://h' };
    expect(checkInput(callbackQuery, denied)).toEqual(denied);
    expect(refusal(callbackQuery, { code: 'c', other: 'x' })).toBe('"other" is not allowed');
  });

  it('accepts an empty optional string and an absent optional body', () => {
    expect(checkInput(orgQuery, { org: '' })).toEqual({ org: '' });
    expect(checkInput(nextQuery, { next: '' })).toEqual({ next: '' });
    expect(checkInput(createdQuery, { code: '' })).toEqual({ code: '' });
    expect(checkInput(signInCodeBody, undefined)).toBeUndefined();
    expect(checkInput(connectionFieldsBody, {})).toEqual({});
    expect(checkInput(connectionFieldsBody, { fields: { A: '' } })).toEqual({ fields: { A: '' } });
  });

  it('refuses a connection field that is not a string', () => {
    expect(refusal(connectionFieldsBody, { fields: { A: 5 } })).toBe('"fields.A" must be a string');
  });

  it('refuses a blank application id and secret', () => {
    expect(refusal(applicationBody, { clientId: ' ', clientSecret: 's' })).toBe(
      '"clientId" is not allowed to be empty',
    );
  });

  it('checks the route parameters', () => {
    expect(checkInput(nameParam, 'github')).toBe('github');
    expect(refusal(nameParam, '')).toBe('"value" is not allowed to be empty');
    expect(refusal(nameParam, 5)).toBe('"value" must be a string');
    expect(checkInput(tokenIdParam, '12')).toBe(12);
    expect(refusal(tokenIdParam, 'x')).toBe('"value" must be a number');
    expect(refusal(tokenIdParam, '1.5')).toBe('"value" must be an integer');
  });
});
