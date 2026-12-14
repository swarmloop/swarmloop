import { sessionGroup, sessionHome } from './session-group';

describe('sessionGroup', () => {
  it('shares one home inside a chat and leaves other steps alone', () => {
    expect(sessionGroup('research')).toBe('plan');
    expect(sessionGroup('plan')).toBe('plan');
    expect(sessionGroup('plan-improve')).toBe('plan');
    expect(sessionHome('research')).toBe('plan');
    expect(sessionHome('implement-improve')).toBe('implement');
    expect(sessionGroup('implement')).toBe('implement');
    expect(sessionGroup('implement-improve')).toBe('implement');
    expect(sessionGroup('implement-other')).toBe('implement');
    expect(sessionGroup('code-review-security')).toBeNull();
    expect(sessionHome('code-review-security')).toBe('code-review-security');
    expect(sessionHome('code-review-report')).toBe('code-review-report');
    expect(sessionGroup('commit')).toBeNull();
  });
});
