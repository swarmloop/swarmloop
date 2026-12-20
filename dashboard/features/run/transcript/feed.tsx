'use client';

import { type ReactElement, useMemo, useState } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Chip from '@mui/material/Chip';
import Skeleton from '@mui/material/Skeleton';
import Typography from '@mui/material/Typography';
import type { StepEvent } from '@contract/steps/step-events';
import type { AgentRole } from './cards/agent-card';
import type { AgentLog } from './agent-log';
import { outputRows, type OutputRow } from './model/action-rows';
import { outputCounts, rowsShown } from './model/output-filters';
import { useOutputFilter } from './filter-url';
import { ActionRowView } from './rows/action-row';
import { NoteLine } from './rows/note-line';
import { OutputToolbar } from './rows/output-toolbar';
import { Card } from './cards/card-choice';
import { AttemptDivider } from './attempt-divider';
import { BubbleLayoutProvider, BubbleProvider, useBubbleLayout } from './bubble';
import { SLOT_WAIT } from '../check-commands';
import { useFollowBottom } from '../use-follow-bottom';
import { problemId } from './cards/problem-card';
import { RADIUS, SIZE, SPACE, useBubbleWidth, useMotionMs } from './tokens';
import type { InterruptionNote } from '@contract/states/interruption';
import { actorOf, groupByActor, groupByAttempt, type IssueLinks, type TranscriptItem } from './model/model';

/** A running step that has been silent for longer than this is said to have no output. */
const SILENT_MS = 2 * 60_000;

/** `live`, `no output for <n> min`, the wait for a check slot, or nothing when the step is not running. A `now` of 0 means the time is not known. */
function statusLine(live: boolean, now: number, lastTime: string | undefined, waitsForSlot: boolean): string | null {
  if (!live) {
    return null;
  }
  if (waitsForSlot) {
    return SLOT_WAIT;
  }
  const silent = lastTime && now > 0 ? now - Date.parse(lastTime) : 0;
  return silent > SILENT_MS ? `no output for ${Math.floor(silent / 60_000)} min` : 'live';
}

/** The words of the problems chip, and of the step header link that goes to the same card. */
export function problemsLabel(count: number): string {
  return `${count} ${count === 1 ? 'problem' : 'problems'}`;
}

/** Three placeholder bubbles, one on the right and two on the left, at the width the real ones get. */
function SkeletonBubbles(): ReactElement {
  const { width } = useBubbleLayout();
  return (
    <>
      {(['left', 'right', 'left'] as const).map((side, index) => (
        <Skeleton
          key={index}
          data-testid="skeleton-bubble"
          variant="rounded"
          height={SIZE.skeleton}
          sx={{
            width,
            maxWidth: '100%',
            mt: SPACE.actor,
            borderRadius: RADIUS.bubble,
            alignSelf: side === 'right' ? 'flex-end' : 'flex-start',
          }}
        />
      ))}
    </>
  );
}

/** The line above the rows: the note, the problems chip that scrolls to the first problem, and the status of the step. */
function TopBar({
  note,
  problems,
  status,
}: {
  note: string | undefined;
  problems: TranscriptItem[];
  status: string | null;
}): ReactElement {
  return (
    <Box
      sx={{
        position: 'sticky',
        top: 0,
        zIndex: 2,
        height: SIZE.topBar,
        flexShrink: 0,
        boxSizing: 'border-box',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: SPACE.part,
        bgcolor: 'background.paper',
      }}
    >
      <Box sx={{ display: 'flex', alignItems: 'center', gap: SPACE.part, minWidth: 0 }}>
        {note ? (
          <Typography variant="caption" color="text.secondary">
            {note}
          </Typography>
        ) : null}
        {problems.length > 0 ? (
          <Chip
            size="small"
            color="error"
            variant="outlined"
            label={problemsLabel(problems.length)}
            onClick={() =>
              document.getElementById(problemId(problems[0].event.eventId))?.scrollIntoView({ block: 'center' })
            }
          />
        ) : null}
      </Box>
      <Typography variant="caption" color="text.secondary">
        {status}
      </Typography>
    </Box>
  );
}

/** One row of an attempt: an action, a note or a card. */
function rowView(row: OutputRow, cardOf: (item: TranscriptItem) => ReactElement, now: number): ReactElement {
  if (row.row === 'card') {
    return cardOf(row.item);
  }
  return row.row === 'note' ? (
    <NoteLine key={row.key} note={row} />
  ) : (
    <ActionRowView key={row.key} row={row} now={now} />
  );
}

export function TranscriptFeed({
  runKey,
  events,
  issues = new Map(),
  interruptions,
  agent = null,
  role = null,
  live = false,
  now = 0,
  activities = true,
  waitsForSlot = false,
  note,
}: {
  runKey: string;
  /** What the step recorded. Null while it is read: the feed shows placeholders. */
  events: StepEvent[] | null;
  /** The note of each attempt a server restart cut, by attempt id. */
  interruptions?: ReadonlyMap<string, InterruptionNote>;
  /** The log and the exchanges of the visit shown. They go into the card of its last agent launch. */
  agent?: AgentLog | null;
  /** The role and tier of the step's agent, which its card names. */
  role?: AgentRole | null;
  /** The issues of the whole run, so a card can link to the window the issue came from. */
  issues?: IssueLinks;
  /** Whether the step is still running, so the feed is still being added to. */
  live?: boolean;
  /** The time now in ms, to tell how long a running step has been silent. */
  now?: number;
  /** Whether the activity cards show. The checks window leaves them out: it lists its commands itself. */
  activities?: boolean;
  /** The checks step has no running command and a waiting one: the line says so in place of the silence. */
  waitsForSlot?: boolean;
  /** A quiet sentence for the top line, beside the problems chip. */
  note?: string;
}): ReactElement {
  const width = useBubbleWidth();
  const ms = useMotionMs();
  const layout = useMemo(() => ({ width, ms }), [width, ms]);
  const [follow, setFollow] = useState(true);
  const [filter, setFilter] = useOutputFilter();
  const { box, onScroll, unseen, scrollToBottom } = useFollowBottom(events?.length ?? 0, '', follow);
  const attempts = useMemo(() => groupByAttempt(events ?? [], interruptions), [events, interruptions]);
  const all = useMemo(() => attempts.flatMap((group) => group.items), [attempts]);
  const groups = useMemo(
    () =>
      attempts
        .map((group) => ({ ...group, rows: outputRows(groupByActor(group.items)) }))
        .filter((group) => group.rows.length > 0),
    [attempts],
  );
  const counts = useMemo(() => outputCounts(groups.flatMap((group) => group.rows)), [groups]);
  const shown = groups
    .map((group) => ({ ...group, rows: rowsShown(group.rows, filter) }))
    .filter((group) => group.rows.length > 0);
  const problems = all.filter((item) => item.problem);
  const lastLaunch = useMemo(() => all.filter((item) => item.bubble).at(-1), [all]);
  const lastTime = events?.at(-1)?.occurredAt;

  return (
    <BubbleLayoutProvider value={layout}>
      {events !== null ? (
        <OutputToolbar
          filter={filter}
          counts={counts}
          onFilter={setFilter}
          follow={follow}
          onFollow={setFollow}
          launch={lastLaunch?.bubble}
          role={role}
        />
      ) : null}
      <Box sx={{ mt: 2, minWidth: 0, position: 'relative' }}>
        <Box
          ref={box}
          role="log"
          aria-live="polite"
          aria-label="Transcript"
          data-testid="transcript-feed"
          onScroll={onScroll}
          sx={{
            maxHeight: SIZE.feed,
            overflowY: 'auto',
            overflowX: 'hidden',
            display: 'flex',
            flexDirection: 'column',
          }}
        >
          <TopBar note={note} problems={problems} status={statusLine(live, now, lastTime, waitsForSlot)} />
          {events === null ? <SkeletonBubbles /> : null}
          {events !== null && shown.length === 0 ? (
            <Typography variant="body2" color="text.secondary" sx={{ py: SPACE.divider, textAlign: 'center' }}>
              {groups.length === 0 ? 'Nothing to show yet' : 'Nothing under this filter'}
            </Typography>
          ) : null}
          {shown.map((group) => {
            const cardOf = (item: TranscriptItem): ReactElement => (
              <BubbleProvider
                key={item.event.eventId}
                value={{
                  actor: actorOf(item),
                  time: item.event.occurredAt,
                  grouped: item.grouped ?? false,
                  problem: item.problem,
                  eventId: item.event.eventId,
                }}
              >
                <Card
                  runKey={runKey}
                  item={item}
                  issues={issues}
                  attempt={group.number}
                  agent={item.event.eventId === lastLaunch?.event.eventId ? agent : null}
                  role={role}
                  live={live}
                  activities={activities}
                />
              </BubbleProvider>
            );
            return (
              <Box key={group.attemptId} sx={{ display: 'flex', flexDirection: 'column', minWidth: 0 }}>
                <AttemptDivider group={group} />
                {group.rows.map((row) => rowView(row, cardOf, now))}
              </Box>
            );
          })}
        </Box>
        {unseen ? (
          <Button
            size="small"
            variant="contained"
            onClick={scrollToBottom}
            sx={{
              position: 'absolute',
              bottom: SPACE.part,
              left: '50%',
              transform: 'translateX(-50%)',
              borderRadius: RADIUS.pill,
            }}
          >
            New messages
          </Button>
        ) : null}
      </Box>
    </BubbleLayoutProvider>
  );
}
