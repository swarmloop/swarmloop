'use client';

import { type ReactElement, useEffect, useState } from 'react';
import Accordion from '@mui/material/Accordion';
import AccordionDetails from '@mui/material/AccordionDetails';
import AccordionSummary from '@mui/material/AccordionSummary';
import Typography from '@mui/material/Typography';
import type { AgentCallTextsView, AgentCallView } from '@contract/steps/agent-call';
import { DisclosureIcon } from '../../../components/ui/disclosure-icon';
import { getCallTexts } from '../../../lib/endpoints/endpoints';
import { duration } from '../../../lib/format/format';

type Texts =
  | { state: 'loading' }
  | { state: 'failed'; message: string }
  | { state: 'loaded'; texts: AgentCallTextsView; forMs: number };

function Block({ title, text, size }: { title: string; text: string; size: number }): ReactElement {
  return (
    <>
      <Typography variant="overline">{title}</Typography>
      <Typography component="pre" sx={{ whiteSpace: 'pre-wrap', fontFamily: 'var(--font-mono)', fontSize: size }}>
        {text}
      </Typography>
    </>
  );
}

/**
 * One agent call of a run: its model and time, and its prompt and answer, which are read from the server when the
 * person opens it, never with the step. A load that failed is tried again the next time it opens.
 */
export function CallAccordion({
  runKey,
  call,
  textSize,
}: {
  runKey: string;
  call: AgentCallView;
  textSize: number;
}): ReactElement {
  const [texts, setTexts] = useState<Texts | null>(null);
  const [expanded, setExpanded] = useState(false);

  const load = (): void => {
    const forMs = call.durationMs;
    getCallTexts(runKey, call.id)
      .then((loaded) => setTexts({ state: 'loaded', texts: loaded, forMs }))
      .catch((cause: unknown) =>
        setTexts({ state: 'failed', message: cause instanceof Error ? cause.message : 'the request failed' }),
      );
  };

  const opened = (open: boolean): void => {
    setExpanded(open);
    if (open && (!texts || texts.state === 'failed')) {
      setTexts({ state: 'loading' });
      load();
    }
  };

  // A launch that was still running when it was read has a longer time once it ends or takes a follow-up: read it again.
  const staleFor = texts?.state === 'loaded' && texts.forMs !== call.durationMs ? call.durationMs : null;
  useEffect(() => {
    if (expanded && staleFor !== null) {
      load();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- load reads props that staleFor already follows
  }, [expanded, staleFor]);

  return (
    <Accordion
      disableGutters
      elevation={0}
      onChange={(_event, expanded) => opened(expanded)}
      sx={{ borderTop: 1, borderColor: 'divider', bgcolor: 'transparent' }}
    >
      <AccordionSummary expandIcon={<DisclosureIcon />}>
        <Typography variant="body2">
          {call.model} · {duration(call.durationMs)}
        </Typography>
      </AccordionSummary>
      <AccordionDetails>
        {texts?.state === 'loaded' ? (
          <>
            <Block title="Request" text={texts.texts.request} size={textSize} />
            <Block title="Response" text={texts.texts.response} size={textSize} />
          </>
        ) : texts?.state === 'failed' ? (
          <Typography color="error">{`The prompt and answer could not be loaded: ${texts.message}`}</Typography>
        ) : (
          <Typography variant="body2">Loading the prompt and answer…</Typography>
        )}
      </AccordionDetails>
    </Accordion>
  );
}
