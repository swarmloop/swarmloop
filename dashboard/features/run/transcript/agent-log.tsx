import { type ReactElement, useState } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import type { AgentCallView } from '@contract/steps/agent-call';
import { LogTranscript } from '../history/log-transcript';
import { useRawLog } from '../history/use-raw-log';
import { CallAccordion } from './call-accordion';
import { DETAIL } from './tokens';

/** What the window knows about the agent of the visit it shows: where its raw log is stored and the model exchanges. */
export interface AgentLog {
  runKey: string;
  step: string;
  /** The attempt whose stored events are the raw log; null when the visit has none. */
  attemptId: string | null;
  /** The run's old files were removed, and the full transcript with them. */
  filesRemoved: boolean;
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

/** The raw log of an agent attempt, read from its stored events when it is shown: the last page first. */
function RawLog({ agent }: { agent: AgentLog }): ReactElement {
  const { messages, hasEarlier, loadEarlier } = useRawLog(agent.runKey, agent.step, agent.attemptId, agent.running);
  return (
    <LogTranscript
      messages={messages ?? []}
      hasEarlier={hasEarlier}
      loadEarlier={loadEarlier}
      filesRemoved={agent.filesRemoved}
    />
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
      {agent.attemptId ? (
        <Box sx={{ mt: 1 }}>
          <Button size="small" onClick={() => setShown(!open)} aria-expanded={open}>
            {tools ? 'show raw log' : open ? 'hide log' : 'show log'}
          </Button>
          {open ? (
            <Box sx={{ mt: 1, maxHeight: DETAIL.maxHeight, overflow: 'auto' }}>
              <RawLog agent={agent} />
            </Box>
          ) : null}
        </Box>
      ) : null}
      <Exchanges runKey={agent.runKey} exchanges={agent.exchanges} />
    </>
  );
}
