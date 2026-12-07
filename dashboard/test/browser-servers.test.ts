import { describe, expect, it } from 'vitest';
import { OWN_APP_URL, servesOwnApp } from './browser-servers';

describe('servesOwnApp', () => {
  it('serves the app when no app address is set', () => {
    expect(servesOwnApp(undefined)).toBe(true);
    expect(servesOwnApp('')).toBe(true);
  });

  it('serves the app at the address CI uses, with or without a trailing slash', () => {
    expect(servesOwnApp(OWN_APP_URL)).toBe(true);
    expect(servesOwnApp(`${OWN_APP_URL}/`)).toBe(true);
  });

  it('serves nothing when another address serves the app', () => {
    expect(servesOwnApp('http://10.1.0.2:3921/')).toBe(false);
  });
});
