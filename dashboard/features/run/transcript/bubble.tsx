import { createContext, type ReactElement, type ReactNode, useContext, useState } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Collapse from '@mui/material/Collapse';
import Typography from '@mui/material/Typography';
import type { Theme } from '@mui/material/styles';
import { ACCENT, type Accent, BUBBLE_WIDTH, DETAIL, MOTION_MS, RADIUS, SIZE, SPACE, TINT } from './tokens';
import { problemId } from './problem-card';
import type { Side } from './transcript-model';
import type { Actor } from './transcript-actors';
import { BubbleFooter, BubbleHeader, BubbleProgress } from './bubble-parts';
import type { Problem } from './transcript-problems';

/** What the feed knows about the card it renders: who speaks, when, whether the actor repeats, and whether it failed. */
interface BubbleItem {
  actor: Actor;
  /** The ISO time of the event. */
  time: string;
  grouped: boolean;
  problem: Problem | null;
  eventId: string;
}

const BubbleContext = createContext<BubbleItem | null>(null);

/** What the media queries say, read once by the feed: the width of every bubble, and the duration of a transition (0 under reduced motion). */
interface BubbleLayout {
  width: string;
  ms: number;
}

const LayoutContext = createContext<BubbleLayout>({ width: BUBBLE_WIDTH.phone, ms: MOTION_MS });

export const BubbleLayoutProvider = LayoutContext.Provider;

export const useBubbleLayout = (): BubbleLayout => useContext(LayoutContext);

/** The feed wraps each card in it, so a card says only what it shows and `Bubble` knows the rest. */
export const BubbleProvider = BubbleContext.Provider;

const ALONE: BubbleItem = {
  actor: { kind: 'server', name: 'Server' },
  time: '',
  grouped: false,
  problem: null,
  eventId: '',
};

/** The palette as CSS variables when the theme has them, so one rule serves both color schemes. */
const palette = (theme: Theme) => (theme.vars ?? theme).palette;

/** A monospace line or block. It scrolls sideways inside its box, so it never widens a bubble. */
export function Code({ children, title }: { children: ReactNode; title?: string }): ReactElement {
  return (
    <Box
      component="code"
      data-code
      title={title}
      sx={{
        display: 'block',
        whiteSpace: 'pre',
        overflowX: 'auto',
        fontFamily: 'var(--font-mono)',
        fontSize: 'inherit',
      }}
    >
      {children}
    </Box>
  );
}

/** A quiet button that opens `children` in place, in the monospace block with its own scroll. */
export function Detail({
  label,
  lines,
  children,
}: {
  label: string;
  lines?: number;
  children: ReactNode;
}): ReactElement {
  const [open, setOpen] = useState(false);
  const { ms } = useBubbleLayout();
  return (
    <Box sx={{ minWidth: 0 }}>
      <Button
        size="small"
        color="inherit"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
        sx={{ color: 'text.secondary' }}
      >
        {`${open ? 'Hide' : 'Show'} ${label}${lines ? ` · ${lines} lines` : ''}`}
      </Button>
      <Collapse in={open} timeout={ms} unmountOnExit>
        <Box
          sx={{
            mt: SPACE.group,
            p: SPACE.part,
            minWidth: 0,
            overflow: 'auto',
            maxHeight: DETAIL.maxHeight,
            bgcolor: 'background.default',
            borderRadius: RADIUS.detail,
            fontFamily: 'var(--font-mono)',
            fontSize: DETAIL.fontSize,
            lineHeight: DETAIL.lineHeight,
          }}
        >
          {children}
        </Box>
      </Collapse>
    </Box>
  );
}

/** The id of a card: the anchor a link leads to (the card can then take the focus), else the id of its problem. */
function frameLink(anchor: string | undefined, problem: string | undefined): { id?: string; tabIndex?: number } {
  return anchor ? { id: anchor, tabIndex: -1 } : { id: problem };
}

/**
 * The one frame of every card: a chat bubble of fixed width in the left lane (what the step did) or the right lane
 * (what came in). `children` is the body line, `meta` the footer chips, `detail` stays closed until asked for.
 */
export function Bubble({
  side,
  title,
  type = 'activity',
  running = false,
  children,
  meta,
  detail,
  detailLabel = 'details',
  detailLines,
  anchor,
}: {
  side: Side;
  title: string;
  type?: Accent;
  running?: boolean;
  children: ReactNode;
  meta?: ReactNode;
  detail?: ReactNode;
  detailLabel?: string;
  detailLines?: number;
  /** The id a link in the page leads to; the card can then take the focus. */
  anchor?: string;
}): ReactElement {
  const { actor, time, grouped, problem, eventId } = useContext(BubbleContext) ?? ALONE;
  const { width, ms } = useBubbleLayout();
  const phone = width === BUBBLE_WIDTH.phone;
  const lane = side === 'right' ? 'right' : 'left';
  const accent = ACCENT[problem ? 'problem' : type];
  const shown = problem ? problem.cause : title;
  return (
    <Box
      component="article"
      {...frameLink(anchor, problem ? problemId(eventId) : undefined)}
      aria-label={problem ? `Error: ${problem.cause}` : `${actor.name} ${title}`}
      sx={(theme) => ({
        position: 'relative',
        // A card never shrinks below its content in a column: the list scrolls instead.
        flexShrink: 0,
        overflow: 'hidden',
        boxSizing: 'border-box',
        alignSelf: side === 'right' ? 'flex-end' : 'flex-start',
        width,
        maxWidth: '100%',
        minWidth: 0,
        mt: grouped ? SPACE.group : SPACE.actor,
        p: SPACE.pad,
        display: 'flex',
        flexDirection: 'column',
        gap: SPACE.part,
        bgcolor: 'background.paper',
        ...(problem
          ? {
              backgroundImage: `linear-gradient(color-mix(in srgb, ${palette(theme).error.main} ${TINT.problem}, transparent), color-mix(in srgb, ${palette(theme).error.main} ${TINT.problem}, transparent))`,
            }
          : {}),
        border: 1,
        borderColor: problem ? 'error.main' : 'divider',
        borderRadius: RADIUS.bubble,
        [side === 'right' ? 'borderBottomRightRadius' : 'borderBottomLeftRadius']: RADIUS.tail,
        ...theme.applyStyles('light', {
          boxShadow: `0 1px 2px color-mix(in srgb, ${palette(theme).text.primary} ${TINT.shadow}, transparent)`,
        }),
        animationName: ms ? 'swarmloop-fade' : 'none',
        animationDuration: `${ms}ms`,
        '&::before': {
          content: '""',
          position: 'absolute',
          top: 0,
          bottom: 0,
          [lane]: 0,
          width: SIZE.stripe,
          bgcolor: accent,
        },
      })}
    >
      {running ? <BubbleProgress ms={ms} /> : null}
      <BubbleHeader
        side={side}
        actor={actor}
        grouped={grouped}
        problem={problem}
        shown={shown}
        phone={phone}
        time={time}
      />
      <Typography
        data-testid="card-main"
        variant="body2"
        component="div"
        sx={{ minWidth: 0, overflowWrap: 'anywhere' }}
      >
        {children}
      </Typography>
      <BubbleFooter meta={meta} problem={problem} eventId={eventId} />
      {detail ? (
        <Detail label={detailLabel} lines={detailLines}>
          {detail}
        </Detail>
      ) : null}
    </Box>
  );
}
