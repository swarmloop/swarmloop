import type { RunImageView } from '../../../contract/documents/run-files';
import { agentImagePath, imageRelativePath } from './image-path';

const image = (path: string): RunImageView => ({
  step: 'plan',
  round: '7',
  kind: 'drawing',
  screen: 'overview',
  width: 20,
  height: 10,
  scheme: 'light',
  path,
});

describe('imageRelativePath and agentImagePath', () => {
  it('gives a run image the path the agent sees it at under the brief folder', () => {
    const relative = imageRelativePath('PROJ-1', image('/files/PROJ-1/images/plan/7/overview-20x10-light.png'));
    expect(relative).toBe('plan/7/overview-20x10-light.png');
    expect(agentImagePath(relative)).toBe('/work/brief/images/plan/7/overview-20x10-light.png');
  });

  it('decodes an encoded name', () => {
    const relative = imageRelativePath('PROJ-1', image('/files/PROJ-1/images/plan/7/menu%20open-20x10-light.png'));
    expect(relative).toBe('plan/7/menu open-20x10-light.png');
  });
});
