'use client';

import type { ReactElement, ReactNode } from 'react';
import Box from '@mui/material/Box';
import Link from '@mui/material/Link';
import Typography from '@mui/material/Typography';
import type { RunBriefView } from '@contract/views/run-brief';
import { when } from '../../lib/format/format';
import { MarkdownBody } from '../../components/ui/markdown-body';
import { useBacklog } from '../backlogs';
import { PlannedBrief, READING_WIDTH } from './planned-brief';

/** The task the run is, as `backlog / slug` with its revision: the backlog row's, else the one the brief carries. */
export function TaskChip({ task }: { task: { backlog: string; slug: string; revision: number } }): ReactElement {
  const { view } = useBacklog(task.backlog);
  const revision = view?.tasks.find((item) => item.slug === task.slug)?.revision ?? task.revision;
  return (
    <Box
      component="span"
      sx={{
        border: 1,
        borderColor: 'divider',
        borderRadius: 5,
        px: 1.5,
        py: 0.5,
        fontFamily: 'var(--font-mono)',
        fontSize: 12,
        color: 'text.secondary',
        whiteSpace: 'nowrap',
      }}
    >
      {`${task.backlog} / ${task.slug} `}
      <Box component="span" sx={{ opacity: 0.7 }}>{`rev ${revision}`}</Box>
    </Box>
  );
}

function Linked({
  title,
  items,
}: {
  title: string;
  items: { text: string; url?: string | null }[];
}): ReactElement | null {
  if (items.length === 0) {
    return null;
  }
  return (
    <Box component="section" aria-label={title} sx={{ maxWidth: READING_WIDTH }}>
      <Typography variant="subtitle2">{title}</Typography>
      <Box component="ul" sx={{ m: 0, pl: 2.5 }}>
        {items.map((item, index) => (
          <li key={`${item.text}-${index}`}>{item.url ? <Link href={item.url}>{item.text}</Link> : item.text}</li>
        ))}
      </Box>
    </Box>
  );
}

function Section({ children }: { children: ReactNode }): ReactElement {
  return <Box sx={{ p: 2, minWidth: 0, display: 'grid', gap: 2, alignContent: 'start' }}>{children}</Box>;
}

/** What the run was given: its brief, the instructions added later, and the tickets, pages and files of its requirements. */
export function BriefPart({
  runKey,
  view,
  reload,
}: {
  runKey: string;
  view: RunBriefView;
  reload: () => void;
}): ReactElement {
  const { brief, requirements } = view;
  return (
    <Section>
      {brief.planned && brief.task ? (
        <PlannedBrief runKey={runKey} brief={brief} task={brief.task} reload={reload} />
      ) : (
        <Box sx={{ maxWidth: READING_WIDTH }}>
          <MarkdownBody text={brief.text} />
        </Box>
      )}
      {brief.instructions.length > 0 ? (
        <Box
          component="section"
          aria-label="Later instructions"
          sx={{ maxWidth: READING_WIDTH, display: 'grid', gap: 1.5 }}
        >
          <Typography variant="subtitle2">Later instructions</Typography>
          {brief.instructions.map((instruction) => (
            <Box key={`${instruction.at}-${instruction.text}`}>
              <Typography variant="caption" color="text.secondary">
                {instruction.by === null ? when(instruction.at) : `${when(instruction.at)} · ${instruction.by}`}
              </Typography>
              <MarkdownBody text={instruction.text} />
            </Box>
          ))}
        </Box>
      ) : null}
      {requirements ? (
        <>
          <Linked
            title="Tickets"
            items={requirements.tickets.map((ticket) => ({
              text: [ticket.key, ticket.summary].filter(Boolean).join(' ') || 'ticket',
              url: ticket.url,
            }))}
          />
          <Linked
            title="Pages"
            items={requirements.pages.map((page) => ({ text: page.title ?? page.id ?? 'page', url: page.url }))}
          />
          <Linked
            title="Files"
            items={requirements.files.map((file) => ({ text: file.name ?? 'file', url: file.url }))}
          />
        </>
      ) : null}
    </Section>
  );
}
