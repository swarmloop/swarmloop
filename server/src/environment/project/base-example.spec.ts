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

  it('lists an ARCHITECTURE.md among its files, written as `Proving the work` says', () => {
    const files = text.slice(text.indexOf('## (a) Files'), text.indexOf('## (b) Checks'));
    const entry = files.split('\n').find((line) => line.startsWith('- `ARCHITECTURE.md`'));

    expect(entry).toContain('Proving the work');
    expect(entry).toContain('the one path data takes through them and which part owns which state');
  });
});
