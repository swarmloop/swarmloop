import { type ReactElement, type ReactNode, useState } from 'react';
import CheckCircleOutline from '@mui/icons-material/CheckCircleOutline';
import ChevronRight from '@mui/icons-material/ChevronRight';
import CloudOutlined from '@mui/icons-material/CloudOutlined';
import DescriptionOutlined from '@mui/icons-material/DescriptionOutlined';
import EditOutlined from '@mui/icons-material/EditOutlined';
import ErrorOutline from '@mui/icons-material/ErrorOutline';
import SearchOutlined from '@mui/icons-material/SearchOutlined';
import TerminalOutlined from '@mui/icons-material/TerminalOutlined';
import Box from '@mui/material/Box';
import ButtonBase from '@mui/material/ButtonBase';
import { duration } from '../../../../lib/format/format';
import { Code } from '../bubble';
import { CommandOutput } from '../cards/command-card';
import { ShortText } from '../details/short-text';
import type { ActionKind, ActionOpening, ActionRow, ActionState, FoldedRow } from '../model/action-rows';
import { DETAIL } from '../tokens';

/** How many characters of a tool call or its result show before the text opens on click. */
const SHOWN_CHARS = 300;

const KINDS: Record<ActionKind, { word: string; icon: ReactElement }> = {
  run: { word: 'Run', icon: <TerminalOutlined fontSize="small" /> },
  search: { word: 'Search', icon: <SearchOutlined fontSize="small" /> },
  read: { word: 'Read', icon: <DescriptionOutlined fontSize="small" /> },
  edit: { word: 'Edit', icon: <EditOutlined fontSize="small" /> },
  call: { word: 'HTTP call', icon: <CloudOutlined fontSize="small" /> },
};

const STATE_WORDS: Record<ActionState, string> = {
  ok: 'went well',
  failed: 'failed',
  running: 'running',
  unfinished: 'no result',
};

/** The mark at the end of a row: a state is never told by color alone, so it carries its word. */
function Mark({ state }: { state: ActionState }): ReactElement {
  const label = STATE_WORDS[state];
  if (state === 'ok') {
    return <CheckCircleOutline titleAccess={label} fontSize="small" color="success" />;
  }
  if (state === 'failed') {
    return <ErrorOutline titleAccess={label} fontSize="small" color="error" />;
  }
  return (
    <Box
      role="img"
      aria-label={label}
      sx={{
        width: 10,
        height: 10,
        mx: '5px',
        borderRadius: '50%',
        bgcolor: state === 'running' ? 'var(--chart-active)' : 'var(--swarmloop-skipped)',
      }}
    />
  );
}

/** The time of a row: how long it took, or how long it has run when the time now is known. */
function timeOf(durationMs: number | null, at: string, now: number): string {
  if (durationMs !== null) {
    return duration(durationMs);
  }
  return now > 0 ? duration(Math.max(0, now - Date.parse(at))) : '';
}

function Note({ children }: { children: ReactNode }): ReactElement {
  return <Box sx={{ color: 'text.secondary', overflowWrap: 'anywhere' }}>{children}</Box>;
}

/** The whole command and what it printed, from the command's own events. */
function CommandOpening({ opens }: { opens: Extract<ActionOpening, { type: 'command' }> }): ReactElement {
  const { event, end } = opens;
  const result = end
    ? [
        end.timedOut ? 'timed out' : end.cancelled ? 'cancelled' : null,
        `exit ${end.exitCode ?? 'none'}`,
        duration(end.durationMs),
      ]
    : ['running'];
  return (
    <>
      <Code>{`$ ${[event.executable, ...event.args].join(' ')}`}</Code>
      {end?.output ? <CommandOutput end={end} output={end.output} /> : null}
      <Note>{result.filter(Boolean).join(' · ')}</Note>
    </>
  );
}

/** What an agent's tool call recorded: its call, its result and where the whole is. The events hold no more than that. */
function ToolOpening({ opens }: { opens: Extract<ActionOpening, { type: 'tool' }> }): ReactElement {
  const { event } = opens;
  return (
    <>
      <Box sx={{ overflowWrap: 'anywhere' }}>
        {event.tool} <ShortText text={event.detail ?? event.target} max={SHOWN_CHARS} />
      </Box>
      {event.resultLine ? (
        <Box sx={{ overflowWrap: 'anywhere' }}>
          <ShortText text={event.resultLine} max={SHOWN_CHARS} />
        </Box>
      ) : null}
      {event.errorLine ? <Note>{event.errorLine}</Note> : null}
      {event.status === 'unfinished' ? <Note>no result</Note> : null}
      <Note>The whole output is in the step&apos;s log.</Note>
    </>
  );
}

function Opening({ opens }: { opens: ActionOpening }): ReactElement {
  if (opens.type === 'command') {
    return <CommandOpening opens={opens} />;
  }
  if (opens.type === 'tool') {
    return <ToolOpening opens={opens} />;
  }
  if (opens.type === 'call') {
    const { event } = opens;
    return (
      <div>
        {event.method} {event.url} → {event.statusCode ?? 'no response'} · {duration(event.durationMs)}
      </div>
    );
  }
  return <div>{`${opens.reads} read-only git ${opens.reads === 1 ? 'query' : 'queries'}`}</div>;
}

/** The change of an edit: lines added and lines removed. */
function Change({ change }: { change: NonNullable<ActionRow['change']> }): ReactElement {
  return (
    <>
      {' '}
      <Box component="span" sx={{ color: 'success.main' }}>{`+${change.added}`}</Box>{' '}
      <Box component="span" sx={{ color: 'error.main' }}>{`−${change.removed}`}</Box>
    </>
  );
}

/** One line of the Output tab that a click opens in place: the kind, the command or file, its time and its result. */
export function ActionRowView({ row, now }: { row: ActionRow | FoldedRow; now: number }): ReactElement {
  const [open, setOpen] = useState(false);
  const folded = row.row === 'fold';
  const kind = folded ? KINDS.read : KINDS[row.action];
  const durationMs = row.durationMs;
  return (
    <Box>
      <ButtonBase
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        sx={{
          width: '100%',
          display: 'grid',
          gridTemplateColumns: '24px 32px 72px minmax(0, 1fr) auto 24px',
          alignItems: 'center',
          columnGap: 1,
          px: 1,
          py: 0.75,
          borderRadius: 1,
          textAlign: 'start',
          '&:hover': { bgcolor: 'action.hover' },
        }}
      >
        <ChevronRight
          fontSize="small"
          sx={{
            color: 'text.secondary',
            transform: open ? 'rotate(90deg)' : 'none',
            '@media (prefers-reduced-motion: no-preference)': { transition: 'transform 150ms' },
          }}
        />
        <Box sx={{ display: 'flex', color: 'text.secondary' }}>{kind.icon}</Box>
        <Box sx={{ color: 'text.secondary' }}>{folded ? '' : kind.word}</Box>
        <Box
          sx={{
            minWidth: 0,
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap',
            fontFamily: folded ? undefined : 'var(--font-mono)',
            fontSize: folded ? undefined : DETAIL.fontSize,
            gridColumn: folded ? 'span 2' : undefined,
          }}
        >
          {row.line}
          {!folded && row.change ? <Change change={row.change} /> : null}
        </Box>
        <Box sx={{ color: 'text.secondary', fontFamily: 'var(--font-mono)', fontSize: DETAIL.fontSize }}>
          {timeOf(durationMs, row.at, now)}
        </Box>
        {folded ? <Box /> : <Mark state={row.state} />}
      </ButtonBase>
      {open ? (
        <Box
          sx={{
            ml: 7,
            mt: 0.5,
            mb: 1,
            p: 1.5,
            minWidth: 0,
            overflow: 'auto',
            maxHeight: DETAIL.maxHeight,
            bgcolor: 'background.default',
            border: 1,
            borderColor: 'divider',
            borderRadius: 1,
            fontFamily: 'var(--font-mono)',
            fontSize: DETAIL.fontSize,
            lineHeight: DETAIL.lineHeight,
          }}
        >
          {row.row === 'fold' ? (
            row.rows.map((inner) => <ActionRowView key={inner.key} row={inner} now={now} />)
          ) : (
            <Opening opens={row.opens} />
          )}
        </Box>
      ) : null}
    </Box>
  );
}
