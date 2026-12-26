import { postgresText } from './postgres-text';

describe('postgresText', () => {
  it('replaces every NUL character with the replacement character', () => {
    expect(postgresText('a\u0000b\u0000')).toBe('a�b�');
  });

  it('replaces an escaped NUL of a JSON text with the replacement character', () => {
    const replaced = postgresText('{"o":"a\\u0000b"}');
    expect(replaced).toBe('{"o":"a�b"}');
    expect(JSON.parse(replaced)).toEqual({ o: 'a�b' });
  });

  it('keeps an escaped backslash followed by u0000', () => {
    expect(postgresText('{"o":"\\\\u0000"}')).toBe('{"o":"\\\\u0000"}');
    expect(postgresText('{"o":"\\\\\\u0000"}')).toBe('{"o":"\\\\�"}');
  });

  it('leaves a text without NUL as it is', () => {
    expect(postgresText('plain ünïcode 日本')).toBe('plain ünïcode 日本');
  });
});
