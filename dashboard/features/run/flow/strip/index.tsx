'use client';

import type { ReactElement } from 'react';
import Box from '@mui/material/Box';
import Paper from '@mui/material/Paper';
import Typography from '@mui/material/Typography';
import type { FlowView } from '@contract/api';
import { useRobotStrip } from '../../../../lib/appearance/robot-strip';
import { SCENES } from './drawings';
import type { StripStep } from './lines';
import { stripStep } from './scene-of';

const MONO = 'var(--font-mono), monospace';

/** A keyframes rule of the drawing, under its name, which the drawing's own markup refers to. */
type Frames = Record<string, Record<string, string | number>>;

const frames = (name: string, steps: Frames): Record<string, Frames> => ({ [`@keyframes ${name}`]: steps });

/** The movement of the drawing: CSS only, with the names and the rules the drawing's markup uses. */
const MOTION = {
  '& .a': {
    transformBox: 'view-box',
    animation: 'var(--n) var(--d,1s) var(--e,ease-in-out) var(--w,0s) infinite',
  },
  ...frames('star', { '50%': { transform: 'rotate(90deg) scale(.6)' } }),
  ...frames('bob', { '50%': { transform: 'translateY(-2.5px)' } }),
  ...frames('nod', { '0%, 60%, 100%': { transform: 'rotate(0)' }, '30%': { transform: 'rotate(9deg)' } }),
  ...frames('tilt', {
    '0%, 15%': { transform: 'rotate(0)' },
    '45%, 65%': { transform: 'rotate(-26deg)' },
    '95%, 100%': { transform: 'rotate(0)' },
  }),
  ...frames('tilt2', {
    '0%, 15%': { transform: 'rotate(0)' },
    '45%, 65%': { transform: 'rotate(26deg)' },
    '95%, 100%': { transform: 'rotate(0)' },
  }),
  ...frames('tap', { '50%': { transform: 'translateY(-4px)' } }),
  ...frames('swing', { '0%, 100%': { transform: 'rotate(-2.4deg)' }, '50%': { transform: 'rotate(2.4deg)' } }),
  ...frames('zed', {
    '0%': { opacity: 0, transform: 'translate(0,6px) scale(.6)' },
    '30%': { opacity: 1 },
    '100%': { opacity: 0, transform: 'translate(16px,-26px) scale(1.3)' },
  }),
  ...frames('roll', { to: { strokeDashoffset: '-60' } }),
  ...frames('hunt', {
    '0%, 4%': { transform: 'translateX(0) scaleX(1)' },
    '46%': { transform: 'translateX(120px) scaleX(1)' },
    '50%, 54%': { transform: 'translateX(120px) scaleX(-1)' },
    '96%': { transform: 'translateX(0) scaleX(-1)' },
    '100%': { transform: 'translateX(0) scaleX(1)' },
  }),
  ...frames('cross', { '0%': { transform: 'translateX(-30px)' }, '100%': { transform: 'translateX(330px)' } }),
  ...frames('lamp', { '0%, 44%, 72%, 100%': { opacity: 0 }, '50%, 66%': { opacity: 1 } }),
  ...frames('hill', {
    '0%, 8%': { transform: 'translate(0,0)' },
    '58%': { transform: 'translate(120px,-37px)' },
    '64%': { transform: 'translate(120px,-37px)' },
    '80%, 100%': { transform: 'translate(0,0)' },
  }),
  ...frames('ball', {
    '0%, 8%': { transform: 'rotate(0)' },
    '58%, 64%': { transform: 'rotate(420deg)' },
    '80%, 100%': { transform: 'rotate(0)' },
  }),
  ...frames('crawl', { '0%, 100%': { transform: 'translate(0,0)' }, '50%': { transform: 'translate(20px,0)' } }),
  ...frames('fall', {
    '0%': { transform: 'translateY(-14px) rotate(0)', opacity: 1 },
    '100%': { transform: 'translateY(112px) rotate(300deg)', opacity: 0.2 },
  }),
  ...frames('stamp', {
    '0%, 40%': { opacity: 0, transform: 'scale(1.9)' },
    '50%, 90%': { opacity: 1, transform: 'scale(1)' },
    '100%': { opacity: 0 },
  }),
  ...frames('look', { '0%, 40%': { transform: 'translateX(-1.5px)' }, '50%, 90%': { transform: 'translateX(1.8px)' } }),
};

/** The strip under the board: a drawn scene, and three lines of words. A decoration: hidden from a screen reader, no focus. */
export function StripView({ step }: { step: StripStep }): ReactElement {
  return (
    <Paper
      data-testid="robot-strip"
      aria-hidden
      elevation={0}
      sx={{
        mt: 1.5,
        overflow: 'hidden',
        border: 1,
        borderColor: 'divider',
        borderRadius: 1,
        bgcolor: 'background.paper',
        // The card's own width decides the layout, not the window's: a card too narrow for the scene and the words beside it stacks them.
        containerType: 'inline-size',
      }}
    >
      <Box
        sx={{
          display: 'grid',
          gridTemplateColumns: '300px 1fr',
          alignItems: 'center',
          gap: 2.5,
          py: 0.75,
          pr: 2.5,
          pl: 1.5,
          '& svg': { display: 'block', width: '100%', height: 'auto' },
          '@container (max-width: 640px)': {
            gridTemplateColumns: '1fr',
            gap: 0.5,
            pt: 1,
            px: 2,
            pb: 2,
            '& svg': { maxWidth: 300, marginLeft: 'auto', marginRight: 'auto' },
          },
          '@media (prefers-reduced-motion: reduce)': { '& *': { animation: 'none !important' } },
          ...MOTION,
        }}
      >
        <svg viewBox="0 0 320 116" focusable="false" dangerouslySetInnerHTML={SCENES[step.scene]} />
        <Box>
          <Typography
            component="p"
            sx={{ fontFamily: MONO, fontSize: 21, lineHeight: 1.25, fontWeight: 600, color: 'warning.main', m: 0 }}
          >
            <Box component="b" sx={{ display: 'inline-block', mr: 1, animation: 'star 1.6s ease-in-out infinite' }}>
              *
            </Box>
            {`${step.word}…`}
          </Typography>
          <Typography component="p" sx={{ mt: 0.5, fontSize: 16 }}>
            {step.say}
          </Typography>
          <Typography component="p" sx={{ mt: 0.5, fontFamily: MONO, fontSize: 14, color: 'text.secondary' }}>
            {step.joke}
          </Typography>
        </Box>
      </Box>
    </Paper>
  );
}

/** The robot strip under the run board: shown while the choice is on and the run's step has a scene; nothing otherwise. */
export function RobotStrip({ flow }: { flow: FlowView }): ReactElement | null {
  const [on] = useRobotStrip();
  if (!on) return null;
  const step = stripStep(flow);
  return step ? <StripView step={step} /> : null;
}
