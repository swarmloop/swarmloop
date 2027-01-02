'use client';

import type { HTMLAttributes, MouseEvent, ReactElement, ReactNode } from 'react';
import type { Route } from 'next';
import Link from 'next/link';
import Box from '@mui/material/Box';
import ListItem from '@mui/material/ListItem';
import ListItemButton from '@mui/material/ListItemButton';
import Tooltip from '@mui/material/Tooltip';
import Typography from '@mui/material/Typography';
import { Segments, type Segment } from '../progress/segments';

const MONO = 'var(--font-mono)';

const TITLE_CLAMP = {
  display: '-webkit-box',
  WebkitBoxOrient: 'vertical',
  WebkitLineClamp: 2,
  overflow: 'hidden',
  overflowWrap: 'anywhere',
} as const;

interface ListRowProps {
  /** The status icon, drawn through RunStateIcon. */
  icon: ReactNode;
  title: string;
  /** What hovering the title says. */
  titleTip?: string;
  /** The figure at the right of the title, in mono, with what hovering it says. */
  figure?: ReactNode;
  figureTip?: string;
  /** The words under the title. */
  caption?: ReactNode;
  /** The segments of the thin bar under the caption, with the words of the whole. */
  bar?: { segments: Segment[]; label: string };
  selected: boolean;
  /** The title is a link to this when set, beside the row and never around it; plain text otherwise. */
  href?: Route;
  /** A plain click or Enter on the row runs this; on the title link it replaces the browser's navigation, and the href stays for a new tab. */
  onClick?: () => void;
  /** At the start of the title line: a disclosure toggle. */
  toggle?: ReactNode;
  /** At the end of the title line: a row action. */
  action?: ReactNode;
  /** Handlers of the row's list item, for a reveal on hover. */
  itemProps?: HTMLAttributes<HTMLLIElement> & Record<`data-${string}`, string | number>;
}

/** A click the browser handles itself: another button, or a modifier key (a new tab). Enter on the row arrives as a keyboard event with no `button`, and counts as plain. */
function isPlainClick(event: MouseEvent<HTMLElement>): boolean {
  const { button = 0 } = event;
  return button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey;
}

/** One row of a left panel: icon, title, figure, caption and an optional thin bar; a selected row has the selected fill and a 3 px edge. */
export function ListRow({
  icon,
  title,
  titleTip,
  figure,
  figureTip,
  caption,
  bar,
  selected,
  href,
  onClick,
  toggle,
  action,
  itemProps,
}: ListRowProps): ReactElement {
  const indent = { pl: toggle ? 3.5 : 0, ml: 2.75 };
  const titleLink =
    href === undefined
      ? {}
      : {
          component: Link,
          href,
          scroll: false,
          prefetch: false,
          // With an onClick the row is the keyboard stop and opens on Enter; the link is for the pointer and a new tab.
          tabIndex: onClick ? -1 : undefined,
          'aria-current': selected ? ('page' as const) : undefined,
          onClick: (event: MouseEvent<HTMLElement>) => {
            if (!isPlainClick(event)) {
              event.stopPropagation();
            } else if (onClick) {
              event.preventDefault();
            }
          },
        };
  return (
    <ListItem disablePadding disableGutters sx={{ mb: 0.5, borderRadius: 1 }} {...itemProps}>
      <ListItemButton
        component="div"
        data-nav
        selected={selected}
        onClick={(event: MouseEvent<HTMLElement>) => {
          if (onClick && isPlainClick(event)) {
            onClick();
          }
        }}
        sx={{
          position: 'relative',
          borderRadius: 1,
          alignItems: 'flex-start',
          py: 1.5,
          px: 1.5,
          '&:hover': { bgcolor: 'action.hover' },
          '&.Mui-selected, &.Mui-selected:hover': { bgcolor: 'surface.selected' },
          '&.Mui-selected::before': {
            content: '""',
            position: 'absolute',
            left: 0,
            top: 0,
            bottom: 0,
            width: 3,
            borderRadius: '4px 0 0 4px',
            bgcolor: 'primary.main',
          },
        }}
      >
        <Box sx={{ width: '100%', minWidth: 0, display: 'flex', flexDirection: 'column', gap: 0.25 }}>
          <Box sx={{ display: 'flex', alignItems: 'flex-start', gap: 0.75, minWidth: 0 }}>
            {toggle}
            <Box sx={{ pt: 0.25, display: 'flex' }}>{icon}</Box>
            <Tooltip title={titleTip ?? ''} describeChild>
              <Typography
                variant="body2"
                {...titleLink}
                sx={{
                  fontSize: '0.875rem',
                  fontWeight: 500,
                  flex: 1,
                  minWidth: 0,
                  color: 'inherit',
                  textDecoration: 'none',
                  '&:hover': { textDecoration: 'none' },
                  ...TITLE_CLAMP,
                }}
              >
                {title}
              </Typography>
            </Tooltip>
            {figure ? (
              <Tooltip title={figureTip ?? ''}>
                <Typography
                  variant="caption"
                  color="text.secondary"
                  component="div"
                  sx={{ flexShrink: 0, fontFamily: MONO, fontVariantNumeric: 'tabular-nums' }}
                >
                  {figure}
                </Typography>
              </Tooltip>
            ) : null}
            {action}
          </Box>
          {caption ? (
            <Typography
              variant="caption"
              color="text.secondary"
              component="div"
              sx={{ ...indent, fontVariantNumeric: 'tabular-nums', minWidth: 0 }}
            >
              {caption}
            </Typography>
          ) : null}
          {bar ? (
            <Box sx={indent}>
              <Segments shape="bar" segments={bar.segments} label={bar.label} size="thin" />
            </Box>
          ) : null}
        </Box>
      </ListItemButton>
    </ListItem>
  );
}
