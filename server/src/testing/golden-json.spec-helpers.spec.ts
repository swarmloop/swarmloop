import { prettierJson } from './golden-json.spec-helpers';

describe('prettierJson', () => {
  it('keeps an array on one line when it fits, and an object over lines', () => {
    expect(prettierJson({ a: [1, 2], b: {}, c: [], d: ['x', 'y'], e: { f: null } })).toBe(
      '{\n  "a": [1, 2],\n  "b": {},\n  "c": [],\n  "d": ["x", "y"],\n  "e": {\n    "f": null\n  }\n}\n',
    );
  });

  it('breaks an array that holds an object, one item on each line', () => {
    expect(prettierJson({ list: [{ a: 1 }, { b: [2] }] })).toBe(
      '{\n  "list": [\n    {\n      "a": 1\n    },\n    {\n      "b": [2]\n    }\n  ]\n}\n',
    );
  });

  it('breaks an array of words that is wider than the line, one on each line', () => {
    const words = Array.from({ length: 12 }, (_, at) => `word-number-${at}-padded`);
    const text = prettierJson({ words });
    expect(text.split('\n')).toHaveLength(words.length + 5);
    expect(JSON.parse(text)).toEqual({ words });
  });

  it('fills the lines with the numbers of an array that is wider than the line', () => {
    const numbers = Array.from({ length: 40 }, (_, at) => 1000 + at);
    const lines = prettierJson(numbers).split('\n');
    expect(lines[1]).toBe(`  ${numbers.slice(0, 19).join(', ')},`);
    expect(lines.every((line) => line.length <= 120)).toBe(true);
  });
});
