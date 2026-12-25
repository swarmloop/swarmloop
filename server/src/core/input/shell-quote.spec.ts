import { shellQuote } from './shell-quote';

describe('shellQuote', () => {
  it('leaves a word of safe characters as it is', () => {
    expect(shellQuote('http://localhost:80/a-b_c.d=1@x+y')).toBe('http://localhost:80/a-b_c.d=1@x+y');
  });

  it('quotes a word with a space, a shell character or nothing at all', () => {
    expect(shellQuote('a b')).toBe("'a b'");
    expect(shellQuote('$(id)')).toBe("'$(id)'");
    expect(shellQuote('')).toBe("''");
  });

  it('closes and reopens the quotes around a single quote', () => {
    expect(shellQuote("it's")).toBe(`'it'\\''s'`);
  });
});
