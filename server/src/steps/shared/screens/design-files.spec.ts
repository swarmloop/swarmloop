import type { EnvironmentConfig } from '../../../environment/image/manifest-types';
import { designFiles } from './design-files';

const base: EnvironmentConfig = { source: '.swarmloop.json', cache: [], checks: [] };

describe('designFiles', () => {
  it('gives the defaults when the manifest names no design', () => {
    const files = designFiles(base);
    expect(files.rules).toBe('DESIGN.md');
    expect(files.mockups).toBe('design/mockups');
    expect(files.mockupPath('home')).toBe('design/mockups/home.html');
  });

  it.each(['mocks/', 'mocks'])('puts a mockup in the folder %s', (mockups) => {
    const files = designFiles({ ...base, design: { rules: 'docs/D.md', approval: 'agent', mockups } });
    expect(files.rules).toBe('docs/D.md');
    expect(files.mockupPath('cart')).toBe('mocks/cart.html');
  });
});
