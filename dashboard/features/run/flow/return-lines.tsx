'use client';

import type { ReactElement } from 'react';
import { useId, useState } from 'react';
import Box from '@mui/material/Box';
import Tooltip from '@mui/material/Tooltip';
import { useTheme } from '@mui/material/styles';
import type { FlowView } from '@contract/api';
import type { ReturnRoute } from './return-route';
import { returnLine, returnTag } from './return-words';

type ReturnEdge = FlowView['returns'][number];

const QUIET = 0.25;

/** The label of a return bracket: the section that sent it back and how many times, with the whole return in words on hover, focus or tap. */
function ReturnTag({
  edge,
  route,
  phone,
  active,
  onActive,
}: {
  edge: ReturnEdge;
  route: ReturnRoute | undefined;
  phone: boolean;
  active: string | null;
  onActive: (counter: string | null) => void;
}): ReactElement {
  const { step, times } = returnTag(edge);
  const line = returnLine(edge);
  const placed = !phone && route?.tag ? { x: (route.start.x + route.end.x) / 2, y: route.tag.y } : null;
  return (
    <Tooltip
      describeChild
      title={line}
      enterTouchDelay={0}
      open={active === edge.counter}
      onOpen={() => onActive(edge.counter)}
      onClose={() => onActive(null)}
    >
      <Box
        component="span"
        role="note"
        aria-label={line}
        tabIndex={0}
        sx={{
          display: 'inline-flex',
          alignItems: 'center',
          gap: 0.625,
          whiteSpace: 'nowrap',
          bgcolor: 'background.default',
          px: 0.75,
          fontSize: placed ? '0.6875rem' : '0.75rem',
          lineHeight: 1.3,
          color: 'var(--chart-returns)',
          ...(placed
            ? { position: 'absolute', left: placed.x, top: placed.y, transform: 'translate(-50%, -50%)' }
            : { minHeight: phone ? 40 : undefined }),
        }}
      >
        {step}
        <Box component="span" sx={{ fontFamily: 'var(--font-mono)', fontWeight: 500 }}>
          {times}
        </Box>
      </Box>
    </Tooltip>
  );
}

/** The lines of the returns, drawn over the board it sits in, and a note for each: placed on its line, or in a row on top. */
export function ReturnLines({
  returns,
  routes,
  phone,
}: {
  returns: FlowView['returns'];
  routes: ReturnRoute[];
  phone: boolean;
}): ReactElement {
  const theme = useTheme();
  const quiet = (theme.vars ?? theme).palette.text.secondary;
  const loud = (theme.vars ?? theme).palette.text.primary;
  const marker = useId().replace(/[^\w-]/g, '');
  const [active, setActive] = useState<string | null>(null);
  const opacityOf = (counter: string): number => (active === counter ? 1 : active === null ? 0.8 : QUIET);
  const routeOf = (counter: string): ReturnRoute | undefined => routes.find((route) => route.counter === counter);
  const inRow = returns.filter((edge) => phone || !routeOf(edge.counter)?.tag);
  return (
    <>
      {inRow.length > 0 ? (
        <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', columnGap: 2.5 }}>
          {inRow.map((edge) => (
            <ReturnTag
              key={edge.counter}
              edge={edge}
              route={routeOf(edge.counter)}
              phone={phone}
              active={active}
              onActive={setActive}
            />
          ))}
        </Box>
      ) : null}
      {routes.length > 0 ? (
        <Box
          component="svg"
          aria-hidden="true"
          data-testid="return-lines"
          sx={{
            position: 'absolute',
            top: 0,
            left: 0,
            width: '100%',
            height: '100%',
            overflow: 'visible',
            pointerEvents: 'none',
          }}
        >
          <defs>
            <marker
              id={marker}
              viewBox="0 0 8 8"
              refX="6"
              refY="4"
              markerWidth="8"
              markerHeight="8"
              markerUnits="userSpaceOnUse"
              orient="auto"
            >
              <path
                d="M2 1.5L6 4L2 6.5"
                fill="none"
                stroke={quiet}
                strokeWidth="1.25"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </marker>
          </defs>
          {routes.map((route) => {
            const on = active === route.counter;
            return (
              <g key={route.counter}>
                <path
                  d={route.path}
                  data-return={route.counter}
                  fill="none"
                  stroke={on ? loud : quiet}
                  strokeWidth={on ? 1.75 : 1.25}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  opacity={opacityOf(route.counter)}
                  markerEnd={`url(#${marker})`}
                />
                <circle
                  cx={route.start.x}
                  cy={route.start.y}
                  r="2"
                  fill={on ? loud : quiet}
                  opacity={opacityOf(route.counter)}
                />
                <path
                  d={route.path}
                  data-return-hit={route.counter}
                  fill="none"
                  stroke="transparent"
                  strokeWidth="12"
                  style={{ pointerEvents: 'stroke' }}
                  onMouseEnter={() => setActive(route.counter)}
                  onMouseLeave={() => setActive(null)}
                />
              </g>
            );
          })}
        </Box>
      ) : null}
      {returns
        .filter((edge) => !inRow.includes(edge))
        .map((edge) => (
          <ReturnTag
            key={edge.counter}
            edge={edge}
            route={routeOf(edge.counter)}
            phone={phone}
            active={active}
            onActive={setActive}
          />
        ))}
    </>
  );
}
