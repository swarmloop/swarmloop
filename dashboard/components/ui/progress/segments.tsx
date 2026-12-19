import type { ReactElement, ReactNode } from 'react';
import Box from '@mui/material/Box';

export interface Segment {
  key: string;
  value: number;
  /** A theme palette path (`success.main`) or a CSS variable (`var(--chart-active)`). */
  color: string;
  /** What the part is in words, for the aria-label. */
  label: string;
  /** The words of the part when `<label> <value>` does not say it. */
  text?: string;
}

interface SegmentsProps {
  shape: 'ring' | 'bar';
  segments: Segment[];
  /** What the ring holds in its middle. */
  children?: ReactNode;
  /** The words of the whole, put before the parts in the aria-label. */
  label?: string;
  /** The height of a bar: thin for the rows of a list. */
  size?: 'regular' | 'thin';
}

const RADIUS = 47;
const CIRCUMFERENCE = 2 * Math.PI * RADIUS;
const GAP = 4;
const BAR_HEIGHT = { regular: 6, thin: 3 } as const;

function wordsOf(label: string | undefined, segments: Segment[]): string {
  const parts = segments.map((segment) => segment.text ?? `${segment.label} ${segment.value}`).join(', ');
  return label ? `${label}: ${parts}` : parts;
}

function Ring({ segments, total }: { segments: Segment[]; total: number }): ReactElement {
  const gap = segments.length > 1 ? GAP : 0;
  let start = 0;
  return (
    <Box component="svg" viewBox="0 0 100 100" aria-hidden sx={{ display: 'block', width: '100%', height: 'auto' }}>
      <Box
        component="circle"
        cx={50}
        cy={50}
        r={RADIUS}
        fill="none"
        strokeWidth={4}
        data-testid="segments-track"
        sx={{ color: 'divider', stroke: 'currentColor' }}
      />
      {segments.map((segment) => {
        const length = (segment.value / total) * CIRCUMFERENCE;
        const offset = start;
        start += length;
        return (
          <Box
            component="circle"
            key={segment.key}
            data-testid="segment"
            data-key={segment.key}
            cx={50}
            cy={50}
            r={RADIUS}
            fill="none"
            strokeWidth={4}
            strokeDasharray={`${Math.max(length - gap, 0.01)} ${CIRCUMFERENCE}`}
            strokeDashoffset={-offset}
            transform="rotate(-90 50 50)"
            sx={{ color: segment.color, stroke: 'currentColor' }}
          />
        );
      })}
    </Box>
  );
}

/** A thin row of parts set apart by a gap; with no part above 0 it shows one divider-coloured track. */
function Bar({ segments, size }: { segments: Segment[]; size: keyof typeof BAR_HEIGHT }): ReactElement {
  return (
    <Box
      data-testid="segments-track"
      sx={{
        display: 'flex',
        width: '100%',
        height: BAR_HEIGHT[size],
        borderRadius: 1,
        bgcolor: segments.length === 0 ? 'divider' : 'transparent',
      }}
    >
      {segments.map((segment, index) => (
        <Box
          key={segment.key}
          data-testid="segment"
          data-key={segment.key}
          sx={{
            flexGrow: segment.value,
            flexBasis: 0,
            minWidth: 2,
            borderRadius: 1,
            bgcolor: segment.color,
            ml: index === 0 ? 0 : 0.75,
          }}
        />
      ))}
    </Box>
  );
}

/** The one ring and bar of the Overview: one segment per state with a value above 0, one gap between states. */
export function Segments({ shape, segments, children, label, size = 'regular' }: SegmentsProps): ReactElement {
  const shown = segments.filter((segment) => segment.value > 0);
  const total = shown.reduce((sum, segment) => sum + segment.value, 0);
  return (
    <Box
      role="img"
      aria-label={wordsOf(label, segments)}
      sx={{ position: 'relative', width: '100%', maxWidth: '100%', ...(shape === 'ring' && { aspectRatio: '1' }) }}
    >
      {shape === 'ring' ? (
        <>
          <Ring segments={shown} total={total} />
          {children ? (
            <Box
              sx={{
                position: 'absolute',
                inset: 0,
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                justifyContent: 'center',
                textAlign: 'center',
                overflowWrap: 'anywhere',
              }}
            >
              {children}
            </Box>
          ) : null}
        </>
      ) : (
        <Bar segments={shown} size={size} />
      )}
    </Box>
  );
}
