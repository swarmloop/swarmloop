import { withoutSignature } from './signature';

describe('withoutSignature', () => {
  it('drops the signed link line at the end of the text', () => {
    expect(withoutSignature('- [x] tested\n🤖 Generated with [Claude Code](https://claude.com/claude-code)')).toBe(
      '- [x] tested',
    );
  });

  it('drops the line in a text with CRLF line ends and keeps the other lines', () => {
    expect(withoutSignature('- [x] tested\r\n🤖 Generated with Claude Code\r\n- [ ] documented')).toBe(
      '- [x] tested\r\n- [ ] documented',
    );
  });

  it('drops the plain forms, with or without the robot sign', () => {
    expect(withoutSignature('Generated with Claude Code\n- [x] tested')).toBe('- [x] tested');
    expect(withoutSignature('🤖 Generated with Claude Code\n- [x] tested')).toBe('- [x] tested');
    expect(withoutSignature('🤖 Generated with [Claude Code](https://example.com)\n- [x] tested')).toBe('- [x] tested');
  });

  it('drops the line with surrounding spaces and keeps the other lines as they are', () => {
    const text = '## Summary\n  🤖  Generated with Claude Code  \n\n- [x] tested\n  indented line';
    expect(withoutSignature(text)).toBe('## Summary\n\n- [x] tested\n  indented line');
  });

  it('keeps a line that only mentions the signature', () => {
    const text = 'Generated with Claude Code is in the notes.\nSee [the page](https://example.com).';
    expect(withoutSignature(text)).toBe(text);
  });

  it('returns a text without the line as it is', () => {
    const text = '- [x] tested\n\n- [ ] documented\n';
    expect(withoutSignature(text)).toBe(text);
  });
});
