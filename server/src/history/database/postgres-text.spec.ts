import { postgresText } from './postgres-text';

describe('postgresText', () => {
  it('replaces every NUL character with the replacement character', () => {
    expect(postgresText('a\u0000b\u0000')).toBe('a�b�');
  });

  it('leaves a text without NUL as it is', () => {
    expect(postgresText('plain ünïcode 日本')).toBe('plain ünïcode 日本');
  });
});
