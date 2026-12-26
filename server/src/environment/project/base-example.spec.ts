import { readFileSync } from 'fs';
import { join } from 'path';
import { fromSwarmloop } from './config';

const text = readFileSync(join(__dirname, '../../../../skills/implement/project-base.md'), 'utf8');

describe('the project base example', () => {
  it('is a valid .swarmloop.json with at least one check', () => {
    const block = /```json\n([\s\S]*?)\n```/.exec(text)?.[1] ?? '';

    expect(() => fromSwarmloop(block)).not.toThrow();
    expect(fromSwarmloop(block).checks.length).toBeGreaterThan(0);
  });

  it('takes ARCHITECTURE.md from its map task instead of writing it', () => {
    const files = text.slice(text.indexOf('## (a) Files'), text.indexOf('## (b) Checks'));
    const entry = files.split('\n').find((line) => line.startsWith('- `ARCHITECTURE.md`'));

    expect(entry).toContain('is not written by the base');
    expect(entry).toContain('takes its map from the map task before the base');
    expect(entry).not.toContain('Proving the work');
  });

  it('carries an architecture section with an entry for each rule that always applies', () => {
    const block = /```json\n([\s\S]*?)\n```/.exec(text)?.[1] ?? '';
    const section = fromSwarmloop(block).architecture;

    expect(section?.version).toBe(1);
    expect(section?.has).toEqual([]);
    expect(Object.keys(section?.rules ?? {}).sort()).toEqual(
      ['boundaries', 'dangerous-uses', 'errors-and-traces', 'modules', 'shared-once', 'supply-chain'].sort(),
    );
  });
});
