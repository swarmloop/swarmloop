import { renderRounds } from '../../shared/screens/render-rounds';
import type { DrawnPicture } from './draw';
import { agentImagePath, imageRelativePath } from './image-path';

/** The line of one drawn picture: its page or state, and the paths of its renders as the agent sees them. */
function pictureLine(key: string, picture: DrawnPicture): string {
  const { drawing } = picture;
  const label = drawing.state ? `${drawing.page}, state ${drawing.state}` : drawing.page;
  const paths = picture.images.map((image) => agentImagePath(imageRelativePath(key, image)));
  return `- ${label}: ${paths.join(', ')}`;
}

/**
 * Shows the plan agent the renders of its drawings, and lets it draw again until they follow the brief and the design
 * rules, up to RENDER_REQUESTS_PER_VISIT times. A value that comes back with no drawn picture ends the rounds.
 */
export function seeRenders<V extends { drawn: DrawnPicture[] }>(input: {
  key: string;
  value: V;
  redraw: (message: string) => Promise<V>;
}): Promise<V> {
  return renderRounds({
    value: input.value,
    field: 'drawings',
    wants: (value) => value.drawn.length > 0,
    message: (value) =>
      [
        'These are the renders of your drawings. Look at each one against the brief and the design rules:',
        ...value.drawn.map((picture) => pictureLine(input.key, picture)),
        'Send `drawings` again with the drawings to change when one does not follow them. Send the final result without `drawings` when all of them follow them.',
      ].join('\n'),
    again: input.redraw,
  });
}
