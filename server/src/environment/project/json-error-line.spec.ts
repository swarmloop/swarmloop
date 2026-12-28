import { jsonErrorLine } from './json-error-line';

describe('jsonErrorLine', () => {
  it('gives the line of a trailing comma', () => {
    expect(jsonErrorLine('{\n  "version": 1,\n  "checks": ["a",]\n}')).toBe(3);
  });

  it('gives the line of a comment, which strict JSON does not allow', () => {
    expect(jsonErrorLine('{\n  // the image\n  "version": 1\n}')).toBe(2);
  });

  it('gives the line of a single-quoted key', () => {
    expect(jsonErrorLine("{\n  'version': 1\n}")).toBe(2);
  });

  it('gives the line where a text ends before its value is closed', () => {
    expect(jsonErrorLine('{\n  "version": 1,\n  "checks": [')).toBe(3);
  });

  it('gives the first error when a later line has one too', () => {
    expect(jsonErrorLine('{\n  "a": [1,]\n  "b": 2,}')).toBe(2);
  });

  it('gives null for text that is strict JSON', () => {
    expect(jsonErrorLine('{"a": [1, -2.5e3, true, null, "x\\n\\u00e9"]}')).toBeNull();
  });
});
