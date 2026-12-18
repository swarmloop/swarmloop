import { describe, expect, it } from 'vitest';
import { CdpTraffic } from './cdp-traffic.spec-helpers';
import type { Phases } from './phase-lines.spec-helpers';

const navigate = { id: 7, method: 'Page.navigate', sessionId: 'S-PAGE' };
const answer = { id: 7, sessionId: 'S-PAGE' };
const request = { method: 'Network.requestWillBeSent', sessionId: 'S-PAGE', params: { type: 'Document' } };

describe('CdpTraffic.watchNavigation', () => {
  function watch(): { traffic: CdpTraffic; phases: Phases; stop: () => void } {
    const traffic = new CdpTraffic();
    const phases: Phases = {};
    return { traffic, phases, stop: traffic.watchNavigation(phases, performance.now()) };
  }

  it('starts with nothing seen, so a test that sent no navigate says so', () => {
    expect(watch().phases.browserNavigation).toEqual({});
  });

  it("keeps the navigate command, the browser's answer to it and the browser's first document request", () => {
    const { traffic, phases } = watch();
    traffic.note('sent', navigate);
    expect(phases.browserNavigation?.sentMs).toBeGreaterThanOrEqual(0);
    expect(phases.browserNavigation?.answeredMs).toBeUndefined();
    traffic.note('received', answer);
    expect(phases.browserNavigation?.answeredMs).toBeGreaterThanOrEqual(phases.browserNavigation?.sentMs ?? Infinity);
    traffic.note('received', request);
    expect(phases.browserNavigation?.requestMs).toBeGreaterThanOrEqual(
      phases.browserNavigation?.answeredMs ?? Infinity,
    );
  });

  it('takes a message only of the session that sent the navigate, and a request only of a document', () => {
    const { traffic, phases } = watch();
    traffic.note('sent', navigate);
    traffic.note('received', { ...answer, sessionId: 'S-OTHER' });
    traffic.note('received', { ...request, sessionId: 'S-OTHER' });
    traffic.note('received', { ...request, params: { type: 'Fetch' } });
    traffic.note('received', { id: 8, sessionId: 'S-PAGE' });
    expect(phases.browserNavigation).toEqual({ sentMs: expect.any(Number) as number });
  });

  it('takes a message the connection received only, and keeps the first request of the navigation', () => {
    const { traffic, phases } = watch();
    traffic.note('sent', navigate);
    traffic.note('sent', request);
    expect(phases.browserNavigation?.requestMs).toBeUndefined();
    traffic.note('received', request);
    const first = phases.browserNavigation?.requestMs;
    traffic.note('received', request);
    expect(phases.browserNavigation?.requestMs).toBe(first);
  });

  it('keeps the last navigate, without the answer and the request of the one before', () => {
    const { traffic, phases } = watch();
    traffic.note('sent', navigate);
    traffic.note('received', answer);
    traffic.note('received', request);
    traffic.note('sent', { ...navigate, id: 9 });
    expect(phases.browserNavigation?.sentMs).toBeDefined();
    expect(phases.browserNavigation?.answeredMs).toBeUndefined();
    expect(phases.browserNavigation?.requestMs).toBeUndefined();
  });

  it("names the page's oldest command that the browser has not answered when the watch stops", () => {
    const { traffic, phases, stop } = watch();
    traffic.note('sent', navigate);
    traffic.note('received', answer);
    traffic.note('sent', { id: 8, method: 'Emulation.setDeviceMetricsOverride', sessionId: 'S-PAGE' });
    traffic.note('sent', { id: 9, method: 'Runtime.evaluate', sessionId: 'S-PAGE' });
    expect(phases.unansweredCommand).toBeUndefined();
    stop();
    expect(phases.unansweredCommand).toEqual({
      method: 'Emulation.setDeviceMetricsOverride',
      sentMs: expect.any(Number) as number,
    });
  });

  it('names no command once the browser answered it, and none of another session', () => {
    const { traffic, phases, stop } = watch();
    traffic.note('sent', navigate);
    traffic.note('sent', { id: 8, method: 'Runtime.evaluate', sessionId: 'S-PAGE' });
    traffic.note('sent', { id: 9, method: 'Runtime.evaluate', sessionId: 'S-OTHER' });
    traffic.note('received', answer);
    traffic.note('received', { id: 8, sessionId: 'S-PAGE' });
    stop();
    expect(phases.unansweredCommand).toBeNull();
  });

  it('leaves the unanswered command unset for a test that sent no navigate', () => {
    const { traffic, phases, stop } = watch();
    traffic.note('sent', { id: 8, method: 'Runtime.evaluate', sessionId: 'S-PAGE' });
    stop();
    expect(phases.unansweredCommand).toBeUndefined();
  });

  it('keeps nothing after it was stopped', () => {
    const { traffic, phases, stop } = watch();
    stop();
    traffic.note('sent', navigate);
    expect(phases.browserNavigation).toEqual({});
  });
});
