import { describe, expect, it } from 'vitest';
import type { FlowView } from '@contract/api';
import { type BoardLayout, LINE_GAP, railWidth, returnRoutes, topHeight } from './return-route';

type Edge = FlowView['returns'][number];

const edge = (from: string): Edge => ({ counter: from, count: 1, from, to: 'implement' });
const checks = edge('checks');
const review = edge('code-review');
const pipeline = edge('pipeline');
const all = [checks, review, pipeline];

const PHASES: { phase: string; steps: string[] }[] = [
  { phase: 'planning', steps: ['requirements', 'plan'] },
  { phase: 'implementation', steps: ['implement'] },
  { phase: 'checks', steps: ['checks'] },
  { phase: 'code-review', steps: ['code-review'] },
  { phase: 'ci', steps: ['pipeline'] },
];

/** Five columns of 200 px, 22 px apart, under a grid that starts at `gridTop`. */
function desktop(gridTop = 80, phases = PHASES): BoardLayout {
  return {
    phone: false,
    width: 1100,
    gridTop,
    sections: phases.map((phase, index) => ({
      ...phase,
      box: { left: index * 222, right: index * 222 + 200, top: gridTop, bottom: gridTop + 300 },
    })),
  };
}

/** Five rows of 80 px stacked, with a rail for `count` lines on the right. */
function phone(count: number): BoardLayout {
  const width = 390;
  return {
    phone: true,
    width,
    gridTop: 0,
    sections: PHASES.map((phase, index) => ({
      ...phase,
      box: { left: 0, right: width - railWidth(count), top: index * 100, bottom: index * 100 + 80 },
    })),
  };
}

/** The corners of a path made by returnRoutes: its start, the control point of each curve and its last point. */
function corners(path: string): { x: number; y: number }[] {
  const steps = [...path.matchAll(/([MLQ])(-?[\d.]+) (-?[\d.]+)/g)].map(([, command, x, y]) => ({
    command,
    point: { x: Number(x), y: Number(y) },
  }));
  return steps.filter(({ command }, index) => command !== 'L' || index === steps.length - 1).map(({ point }) => point);
}

type Segment = [{ x: number; y: number }, { x: number; y: number }];

function segments(path: string): Segment[] {
  const points = corners(path);
  return points.slice(1).map((point, index) => [points[index], point]);
}

const side = (a: Segment[0], b: Segment[0], c: Segment[0]): number =>
  Math.sign((b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x));

/** Two segments cross when each has the ends of the other on both of its sides. */
const crosses = ([a, b]: Segment, [c, d]: Segment): boolean =>
  side(a, b, c) * side(a, b, d) < 0 && side(c, d, a) * side(c, d, b) < 0;

function anyCrossing(paths: string[]): boolean {
  return paths.some((path, index) =>
    paths
      .slice(index + 1)
      .some((other) => segments(path).some((one) => segments(other).some((two) => crosses(one, two)))),
  );
}

describe('returnRoutes above the board', () => {
  it('starts above its sender, stays between the grid and the room above it, and ends above implement', () => {
    for (const returns of [[checks], [review], [pipeline], all]) {
      const layout = desktop();
      const sections = layout.sections;
      const routes = returnRoutes(layout, returns);

      expect(routes.map((route) => route.counter)).toEqual(returns.map((one) => one.counter));
      for (const route of routes) {
        const sender = sections.find((section) => section.steps.includes(route.counter))!.box;
        const target = sections[1].box;
        expect(route.start.x).toBeGreaterThan(sender.left);
        expect(route.start.x).toBeLessThan(sender.right);
        expect(route.end.x).toBeGreaterThan(target.left);
        expect(route.end.x).toBeLessThan(target.right);
        for (const point of corners(route.path)) {
          expect(point.y).toBeGreaterThanOrEqual(layout.gridTop - topHeight(returns.length));
          expect(point.y).toBeLessThanOrEqual(layout.gridTop);
        }
        expect(route.end.y).toBeLessThan(layout.gridTop);
      }
    }
  });

  it('rounds the corners and ends on the target', () => {
    const [route] = returnRoutes(desktop(), [checks]);

    expect(route.path.startsWith(`M${route.start.x} ${route.start.y}`)).toBe(true);
    expect(route.path.endsWith(`L${route.end.x} ${route.end.y}`)).toBe(true);
    expect(route.path.match(/Q/g)).toHaveLength(2);
  });

  it('draws no two lines across each other', () => {
    const routes = returnRoutes(desktop(), all);

    expect(anyCrossing(routes.map((route) => route.path))).toBe(false);
  });

  it('puts each tag on the lane of its line, 10 px before its sender', () => {
    const routes = returnRoutes(desktop(), all);

    expect(routes.map((route) => route.tag?.right)).toEqual(routes.map((route) => route.start.x - 10));
    const lanes = routes.map((route) => route.tag!.y);
    expect(lanes[0] - lanes[1]).toBe(LINE_GAP);
    expect(lanes[1] - lanes[2]).toBe(LINE_GAP);
  });

  it('keeps neighbouring lines LINE_GAP apart in height and where they end', () => {
    const routes = returnRoutes(desktop(), all);

    const ends = routes.map((route) => route.end.x);
    expect(ends[0] - ends[1]).toBe(LINE_GAP);
    expect(ends[1] - ends[2]).toBe(LINE_GAP);
    expect(routes.map((route) => route.tag!.y)).toEqual([80 - 12, 80 - 12 - LINE_GAP, 80 - 12 - 2 * LINE_GAP]);
  });

  it('skips an edge with a missing section or a sender not after its target, and keeps the others on their lanes', () => {
    const phases = PHASES.filter((phase) => phase.phase !== 'checks');
    const routes = returnRoutes(desktop(80, phases), all);
    const backward = returnRoutes(desktop(), [{ ...checks, from: 'plan' }, review]);

    expect(routes.map((route) => route.counter)).toEqual(['code-review', 'pipeline']);
    expect(routes.map((route) => route.tag?.y)).toEqual([80 - 12, 80 - 12 - LINE_GAP]);
    expect(backward.map((route) => route.counter)).toEqual(['code-review']);
    expect(backward[0].tag?.y).toBe(80 - 12 - LINE_GAP);
  });

  it('gives no route when there is no return', () => {
    expect(returnRoutes(desktop(), [])).toEqual([]);
    expect(returnRoutes(phone(0), [])).toEqual([]);
  });
});

describe('returnRoutes on a phone', () => {
  it('runs on the right of the sections, inside the room of the rail, and ends on implement', () => {
    const layout = phone(3);
    const routes = returnRoutes(layout, all);

    for (const route of routes) {
      const sender = layout.sections.find((section) => section.steps.includes(route.counter))!.box;
      const target = layout.sections[1].box;
      expect(route.start).toEqual({ x: sender.right, y: (sender.top + sender.bottom) / 2 });
      expect(route.end.x).toBe(target.right + 2);
      expect(route.end.y).toBeGreaterThan(target.top);
      expect(route.end.y).toBeLessThan(target.bottom);
      for (const point of corners(route.path)) {
        expect(point.x).toBeGreaterThanOrEqual(sender.right);
        expect(point.x).toBeLessThanOrEqual(layout.width);
      }
      expect(route.tag).toBeNull();
    }
  });

  it('keeps the rail tracks and the ends on implement LINE_GAP apart, and crosses no line', () => {
    const routes = returnRoutes(phone(3), all);

    const tracks = routes.map((route) => corners(route.path)[1].x);
    expect(tracks[1] - tracks[0]).toBe(LINE_GAP);
    expect(tracks[2] - tracks[1]).toBe(LINE_GAP);
    const ends = routes.map((route) => route.end.y);
    expect(ends[0] - ends[1]).toBe(LINE_GAP);
    expect(ends[1] - ends[2]).toBe(LINE_GAP);
    expect(anyCrossing(routes.map((route) => route.path))).toBe(false);
  });

  it('keeps the other lines on their tracks when one edge has no section', () => {
    const layout = phone(2);
    const routes = returnRoutes(layout, [edge('gone'), checks]);

    expect(routes.map((route) => route.counter)).toEqual(['checks']);
    expect(corners(routes[0].path)[1].x).toBe(layout.width - railWidth(2) + LINE_GAP);
  });
});
