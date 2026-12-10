import { type ReactElement, useState } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import type { AgentCallView } from '@contract/steps/agent-call';
import { LogTranscript } from '../history/log-transcript';
import { CallAccordion } from './call-accordion';
import { DETAIL } from './tokens';

/** What the window knows about the agent of the visit it shows: the streamed log and the model exchanges. */
export interface AgentLog {
  runKey: string;
  logs: string;
  running: boolean;
  exchanges: AgentCallView[];
}

/** The agent launches of a visit. Each one loads its prompt and answer when it is opened. */
export function Exchanges({ runKey, exchanges }: { runKey: string; exchanges: AgentCallView[] }): ReactElement {
  return (
    <Box id="exchanges">
      {exchanges.map((exchange, index) => (
        <CallAccordion key={`${exchange.model}-${index}`} runKey={runKey} call={exchange} textSize={DETAIL.fontSize} />
      ))}
    </Box>
  );
}

/**
 * The raw log of an agent and its exchanges. The log is open while the step runs and closed after.
 * `tools` says that the card lists the tool calls already, so the log is the raw one behind a button.
 */
export function AgentLogPanel({
  agent,
  tools,
  open: opened,
}: {
  agent: AgentLog;
  tools: boolean;
  /** Shows the log from the start, for a window that has no card of the agent to hold it. */
  open?: boolean;
}): ReactElement {
  const [shown, setShown] = useState<boolean | null>(null);
  const open = shown ?? opened ?? (agent.running && !tools);
  return (
    <>
      {agent.logs ? (
        <Box sx={{ mt: 1 }}>
          <Button size="small" onClick={() => setShown(!open)} aria-expanded={open}>
            {tools ? 'show raw log' : open ? 'hide log' : 'show log'}
          </Button>
          {open ? (
            <Box sx={{ mt: 1, maxHeight: DETAIL.maxHeight, overflow: 'auto' }}>
              <LogTranscript raw={agent.logs} />
            </Box>
          ) : null}
        </Box>
      ) : null}
      <Exchanges runKey={agent.runKey} exchanges={agent.exchanges} />
    </>
  );
}
