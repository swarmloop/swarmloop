import { checkInput } from '../../core/input/check-input';
import { retentionBody, settingsBody } from './settings-input';

const AGENT = { runtime: 'claude', model: 'opus' };

describe('settingsBody', () => {
  it('accepts a full body and an empty one', () => {
    const body = {
      paysPastLimit: true,
      agents: {
        main: { plan: [{ ...AGENT, effort: 'high' }], implement: [AGENT], review: [AGENT] },
        subtask: { plan: [AGENT] },
        backlog: { plan: [AGENT] },
      },
    };
    expect(checkInput(settingsBody, body)).toEqual(body);
    expect(checkInput(settingsBody, {})).toEqual({});
  });

  it('accepts a language of the list', () => {
    expect(checkInput(settingsBody, { language: 'uk' })).toEqual({ language: 'uk' });
  });

  it.each([
    ['a body that is not an object', 'yes', 'must be of type object'],
    ['a paysPastLimit that is a string', { paysPastLimit: 'true' }, '"paysPastLimit" must be a boolean'],
    ['a language written right to left', { language: 'ar' }, '"language" must be one of'],
    ['a language that is not on the list', { language: 'xx' }, '"language" must be one of'],
    ['a language that is a number', { language: 3 }, '"language" must be one of'],
    ['an unknown key', { theme: 'dark' }, '"theme" is not allowed'],
    ['agents that are a list', { agents: [] }, '"agents" must be of type object'],
    ['an unknown tier', { agents: { side: {} } }, '"agents.side" is not allowed'],
    ['an unknown role', { agents: { main: { chat: [AGENT] } } }, '"agents.main.chat" is not allowed'],
    ['an implement role of the backlog tier', { agents: { backlog: { implement: [AGENT] } } }, 'is not allowed'],
    ['a role that is not a list', { agents: { main: { plan: AGENT } } }, '"agents.main.plan" must be an array'],
    [
      'an empty list',
      { agents: { main: { plan: [] } } },
      '"agents.main.plan" must be a non-empty list; leave the role out to use the server default',
    ],
    ['an agent without a model', { agents: { main: { plan: [{ runtime: 'claude' }] } } }, 'is required'],
    ['an unknown runtime', { agents: { main: { plan: [{ runtime: 'nope', model: 'x' }] } } }, 'runtime'],
    ['a model that is a number', { agents: { main: { plan: [{ runtime: 'claude', model: 3 }] } } }, 'model'],
    [
      'an effort word that is not one',
      { agents: { main: { plan: [{ ...AGENT, effort: 'ultra' }] } } },
      '"agents.main.plan[0].effort" must be one of',
    ],
    [
      'an unknown key of an agent',
      { agents: { main: { plan: [{ ...AGENT, speed: 1 }] } } },
      '"agents.main.plan[0].speed" is not allowed',
    ],
  ])('refuses %s', (_name, body, message) => {
    expect(() => checkInput(settingsBody, body)).toThrow(message);
  });
});

describe('retentionBody', () => {
  it.each([3, 7, 30, null])('accepts %s days', (days) => {
    expect(checkInput(retentionBody, { days })).toEqual({ days });
  });

  it.each([5, '7', 0, true])('refuses %s days with the offered ones', (days) => {
    expect(() => checkInput(retentionBody, { days })).toThrow('days must be 3, 7, 30 or null for never');
  });

  it('refuses a missing days and an unknown key, naming the field', () => {
    expect(() => checkInput(retentionBody, {})).toThrow('"days" is required');
    expect(() => checkInput(retentionBody, { days: 3, keep: 1 })).toThrow('"keep" is not allowed');
  });
});
