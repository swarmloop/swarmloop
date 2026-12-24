import { isRendererSample, rendererSampleSource } from './visit';

describe('the source of a renderer sample', () => {
  it('names the command index and is told from every other source', () => {
    expect(rendererSampleSource(3)).toBe('renderer:3');
    expect(isRendererSample(rendererSampleSource(3))).toBe(true);
    for (const source of ['3', 'agent', 'setup', 'server', null]) {
      expect(isRendererSample(source)).toBe(false);
    }
  });
});
