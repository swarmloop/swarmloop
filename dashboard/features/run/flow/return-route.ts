import type { FlowView } from '@contract/api';
import { returnKey } from './return-words';

type ReturnEdge = FlowView['returns'][number];

/** The one gap, in px, between return lines: the lanes above the board, the ends on a section and the rail tracks. */
export const LINE_GAP = 16;

const DESKTOP_CORNER = 6;
const PHONE_CORNER = 5;

interface Point {
  x: number;
  y: number;
}

/** The edges of a box, in px from the top left of the board. */
interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/** One phase of the board: the steps it shows and where it sits. */
export interface BoardSection {
  phase: string;
  steps: string[];
  box: Box;
}

/** What is measured of the board: its width, the top of its grid and its sections in board order. */
export interface BoardLayout {
  phone: boolean;
  width: number;
  gridTop: number;
  sections: BoardSection[];
}

export interface ReturnRoute {
  counter: string;
  /** The identity of its edge (`returnKey`): two lines of one counter differ by it. */
  key: string;
  /** The SVG path of the line, with rounded corners. */
  path: string;
  start: Point;
  end: Point;
  /** Where the tag of the line sits (its middle line) above the board; null on a phone. */
  tag: { y: number } | null;
}

/** The room above the grid for `count` lanes. */
export function topHeight(count: number): number {
  return 12 + LINE_GAP * count;
}

/** The room right of the grid for `count` rail tracks. */
export function railWidth(count: number): number {
  return 4 + LINE_GAP * count;
}

const centre = (low: number, high: number): number => (low + high) / 2;

/** The offset of the end of lane `lane` from the middle of the target, so the ends stand LINE_GAP apart. */
const endOffset = (lane: number, count: number): number => ((count - 1) / 2 - lane) * LINE_GAP;

const toward = (from: Point, to: Point, length: number): Point => {
  const span = Math.hypot(to.x - from.x, to.y - from.y);
  return span === 0
    ? from
    : { x: from.x + ((to.x - from.x) * length) / span, y: from.y + ((to.y - from.y) * length) / span };
};

/** The SVG path through `points` with every inner corner rounded by up to `radius`. */
function roundedPath(points: Point[], radius: number): string {
  const [first, ...rest] = points;
  let path = `M${first.x} ${first.y}`;
  rest.forEach((corner, index) => {
    const before = points[index];
    const next = rest[index + 1];
    if (!next) {
      path += `L${corner.x} ${corner.y}`;
      return;
    }
    const round = Math.min(
      radius,
      Math.hypot(corner.x - before.x, corner.y - before.y) / 2,
      Math.hypot(next.x - corner.x, next.y - corner.y) / 2,
    );
    const entry = toward(corner, before, round);
    const exit = toward(corner, next, round);
    path += `L${entry.x} ${entry.y}Q${corner.x} ${corner.y} ${exit.x} ${exit.y}`;
  });
  return path;
}

/** A line above the board: up from the sender, along its lane, down onto the target. */
function topRoute(
  layout: BoardLayout,
  sender: Box,
  target: Box,
  lane: number,
  count: number,
): Omit<ReturnRoute, 'counter' | 'key'> {
  const start = { x: centre(sender.left, sender.right), y: layout.gridTop - 2 };
  const laneY = layout.gridTop - 12 - LINE_GAP * lane;
  const end = { x: centre(target.left, target.right) + endOffset(lane, count), y: layout.gridTop - 3 };
  const path = roundedPath([start, { x: start.x, y: laneY }, { x: end.x, y: laneY }, end], DESKTOP_CORNER);
  return { path, start, end, tag: { y: laneY } };
}

/** A line on the right of the board: out of the sender, up its rail track, back onto the target. */
function railRoute(
  layout: BoardLayout,
  sender: Box,
  target: Box,
  lane: number,
  count: number,
): Omit<ReturnRoute, 'counter' | 'key'> {
  const start = { x: sender.right, y: centre(sender.top, sender.bottom) };
  const railX = layout.width - railWidth(count) + LINE_GAP * (lane + 1);
  const end = { x: target.right + 2, y: centre(target.top, target.bottom) + endOffset(lane, count) };
  const path = roundedPath([start, { x: railX, y: start.y }, { x: railX, y: end.y }, end], PHONE_CORNER);
  return { path, start, end, tag: null };
}

const NOT_FOUND = -1;

/**
 * The line of each return, from the section that sent the work back to the section it went to. Lane `i` is the
 * place of the edge in board order of its sender, over all `returns.length` edges, so the lanes always fit the room
 * the board reserves. An edge whose section is missing, or whose sender is not after its target, gets no line and
 * leaves its lane empty.
 */
export function returnRoutes(layout: BoardLayout, returns: ReturnEdge[]): ReturnRoute[] {
  const sectionOf = (step: string): number => layout.sections.findIndex((section) => section.steps.includes(step));
  const byBoard = (index: number): number => (index === NOT_FOUND ? Number.MAX_SAFE_INTEGER : index);
  const ordered = returns
    .map((edge) => ({ edge, from: sectionOf(edge.from), to: sectionOf(edge.to) }))
    .sort((a, b) => byBoard(a.from) - byBoard(b.from));
  return ordered.flatMap(({ edge, from, to }, lane) => {
    if (from === NOT_FOUND || to === NOT_FOUND || from <= to) return [];
    const draw = layout.phone ? railRoute : topRoute;
    return [
      {
        counter: edge.counter,
        key: returnKey(edge),
        ...draw(layout, layout.sections[from].box, layout.sections[to].box, lane, returns.length),
      },
    ];
  });
}
