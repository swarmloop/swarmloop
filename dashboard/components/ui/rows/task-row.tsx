'use client';

import { useState, type ReactElement, type ReactNode } from 'react';
import Link from 'next/link';
import Box from '@mui/material/Box';
import IconButton from '@mui/material/IconButton';
import Typography from '@mui/material/Typography';
import { DisclosureIcon } from '../disclosure-icon';
import { RowFigures } from './row-figures';

const ABOVE_LINK = { position: 'relative', zIndex: 1 } as const;

export interface TaskRowProps {
  title: string;
  /** Where the title links to; the link covers the whole row. */
  href: string;
  slug?: string;
  /** A word after the slug in the same mono style, such as the row's milestone. */
  tag?: string;
  /** The state icon, drawn by the caller. */
  icon: ReactNode;
  time?: string;
  money?: string;
  /** Plain words on their own line under the title, such as the counts of an epic's subtasks. */
  caption?: ReactNode;
  /** The bar under the title. */
  bar?: ReactNode;
  /** True for an epic: a disclosure button shows and hides the children. */
  toggle?: boolean;
  /** Shown under the row while the toggle is open. */
  children?: ReactNode;
  /** The row has a run working: it takes the running fill. */
  running?: boolean;
  /** Replaces the toggle's cell, such as a drag handle. */
  handle?: ReactNode;
  /** At the left of the time and the money, above the link. */
  aside?: ReactNode;
  /** At the far right, shown on hover or focus and always on a touch screen. */
  menu?: ReactNode;
}

function Toggle({ title, open, onToggle }: { title: string; open: boolean; onToggle: () => void }): ReactElement {
  return (
    <IconButton
      size="small"
      aria-label={`${open ? 'Hide' : 'Show'} subtasks of ${title}`}
      aria-expanded={open}
      onClick={onToggle}
      sx={{ ...ABOVE_LINK, width: 40, height: 32, flexShrink: 0 }}
    >
      <DisclosureIcon open={open} />
    </IconButton>
  );
}

function MonoWord({ text }: { text: string }): ReactElement {
  return (
    <Typography component="span" variant="caption" color="text.secondary" sx={{ fontFamily: 'var(--font-mono)' }}>
      {text}
    </Typography>
  );
}

function TitleLine({ title, href, slug, tag }: Pick<TaskRowProps, 'title' | 'href' | 'slug' | 'tag'>): ReactElement {
  return (
    <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'baseline', columnGap: 1, minWidth: 0, minHeight: 24 }}>
      <Box
        component={Link}
        href={{ pathname: href }}
        sx={{
          color: 'inherit',
          fontSize: 14,
          textDecoration: 'none',
          overflowWrap: 'anywhere',
          minWidth: 0,
          '&::after': { content: '""', position: 'absolute', inset: 0 },
        }}
      >
        {title}
      </Box>
      {slug === undefined ? null : <MonoWord text={slug} />}
      {tag === undefined ? null : <MonoWord text={tag} />}
    </Box>
  );
}

/** The one task row: toggle or handle, state icon, title link, slug, caption, bar, time and money, with the controls above the link. */
export function TaskRow(props: TaskRowProps): ReactElement {
  const {
    title,
    icon,
    time,
    money,
    caption,
    bar,
    toggle = false,
    children,
    running = false,
    handle,
    aside,
    menu,
  } = props;
  const [open, setOpen] = useState(false);
  return (
    <Box
      sx={{
        position: 'relative',
        display: 'grid',
        gridTemplateColumns: { xs: '40px 24px minmax(0, 1fr)', md: '40px 24px minmax(0, 1fr) auto' },
        columnGap: 1,
        alignItems: 'start',
        minWidth: 0,
        pl: 1,
        pr: menu === undefined ? 2 : 1,
        py: 1,
        bgcolor: running ? 'surface.running' : undefined,
        '& .task-menu': { opacity: 0 },
        '&:hover .task-menu, &:focus-within .task-menu': { opacity: 1 },
        '@media (hover: none)': { ...(menu === undefined ? {} : { pr: 6 }), '& .task-menu': { opacity: 1 } },
      }}
    >
      <Box sx={{ ...ABOVE_LINK, gridColumn: 1, gridRow: 1, height: 24, display: 'flex', alignItems: 'center' }}>
        {handle ??
          (toggle ? (
            <Toggle title={title} open={open} onToggle={() => setOpen(!open)} />
          ) : (
            <Box data-testid="toggle-cell" sx={{ width: 40, height: 24, flexShrink: 0 }} />
          ))}
      </Box>
      <Box sx={{ gridColumn: 2, gridRow: 1, display: 'flex', alignItems: 'center', height: 24 }}>{icon}</Box>
      <Box sx={{ gridColumn: 3, gridRow: 1, minWidth: 0 }}>
        <TitleLine {...props} />
      </Box>
      <Box sx={{ gridColumn: { xs: 3, md: 4 }, gridRow: { xs: 2, md: 1 }, minWidth: 0 }}>
        <Box
          sx={{
            ...ABOVE_LINK,
            display: 'flex',
            alignItems: 'center',
            justifyContent: { xs: 'flex-start', md: 'flex-end' },
            flexWrap: 'wrap',
            columnGap: 2,
            minHeight: { md: 24 },
          }}
        >
          {aside}
          <RowFigures time={time} money={money} />
        </Box>
      </Box>
      {caption === undefined && bar === undefined ? null : (
        <Box sx={{ gridColumn: 3, gridRow: { xs: 3, md: 2 }, minWidth: 0 }}>
          {caption === undefined ? null : (
            <Typography variant="caption" color="text.secondary" component="div">
              {caption}
            </Typography>
          )}
          {bar === undefined ? null : <Box sx={{ mt: 0.5 }}>{bar}</Box>}
        </Box>
      )}
      {menu === undefined ? null : (
        <Box
          className="task-menu"
          sx={{
            ...ABOVE_LINK,
            position: 'absolute',
            top: '50%',
            right: 2,
            transform: 'translateY(-50%)',
            bgcolor: running ? 'surface.running' : 'background.paper',
          }}
        >
          {menu}
        </Box>
      )}
      {toggle && open ? (
        <Box sx={{ ...ABOVE_LINK, gridColumn: '3 / -1', gridRow: { xs: 4, md: 3 }, minWidth: 0 }}>{children}</Box>
      ) : null}
    </Box>
  );
}
