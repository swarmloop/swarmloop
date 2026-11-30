import { checkTarget } from './target-check';

describe('checkTarget', () => {
  const hosts = ['localhost:3921', 'fonts.example'];

  it('passes a host of the lease, with or without its port', () => {
    expect(checkTarget('http://localhost:3921/overview', hosts)).toEqual({ ok: true });
    expect(checkTarget('https://fonts.example/css', hosts)).toEqual({ ok: true });
  });

  it('refuses a host outside the lease and names it', () => {
    const result = checkTarget('https://other.example/x', hosts);
    expect(result).toEqual({ ok: false, reason: expect.stringContaining('other.example') });
  });

  it('refuses the swarmloop server, which no lease names', () => {
    expect(checkTarget('http://server:3920/runs', hosts).ok).toBe(false);
  });

  it('refuses a scheme that is not http or https', () => {
    expect(checkTarget('file:///etc/passwd', hosts).ok).toBe(false);
  });

  it('refuses text that is not a URL', () => {
    expect(checkTarget('not a url', hosts).ok).toBe(false);
  });
});
