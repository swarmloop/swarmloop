import { StepStopped } from '../../../agent/run/step-stopped';
import { runInHaltScope } from '../../../core/runtime/halt-scope';
import type { RequestStateApi } from '../code-host';
import { requestState } from './request-state';

const NOW = '2026-11-12T10:00:00.000Z';
const REQUEST = 'https://host.example/requests/12';
const CLOSER = 'https://host.example/requests/12/closer';

const api = {
  stateOf: () => ({ state: 'closed', by: null }),
  closerUrl: () => CLOSER,
} as unknown as RequestStateApi;

describe('requestState', () => {
  it('leaves the closer unknown when the closer page cannot be read', async () => {
    const read = (url: string) =>
      url === CLOSER ? Promise.reject(new Error('the closer page is down')) : Promise.resolve({});
    expect(await requestState(api, REQUEST, NOW, read)).toEqual({ state: 'closed', by: null });
  });

  it('ends the closer read that a halt of the step cuts with the halt', async () => {
    const halt = new AbortController();
    const read = (url: string) => {
      if (url !== CLOSER) return Promise.resolve({});
      halt.abort(new StepStopped());
      return Promise.reject(new Error('the closer read was cut'));
    };
    const error: unknown = await runInHaltScope(halt.signal, () => requestState(api, REQUEST, NOW, read)).catch(
      (caught: unknown) => caught,
    );
    expect(error).toBeInstanceOf(StepStopped);
  });
});
