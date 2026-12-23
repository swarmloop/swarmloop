import type { ReactElement } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Typography from '@mui/material/Typography';
import { statusColor } from '../../../../lib/appearance/theme';
import type { CheckCommandView, StepView } from '@contract/api';
import type { InterruptionNote } from '@contract/states/interruption';
import type { StepEvent } from '@contract/steps/step-events';
import type { LogMessage } from '@contract/readable-log/readable-log';
import { LogTranscript } from '../../logs/log-transcript';
import type { AgentRole } from '../../transcript/cards/agent-card';
import { AgentLogPanel, Exchanges, type AgentLog } from '../../transcript/agent-log';
import { DocumentBody } from '../../transcript/details/document-detail';
import { TranscriptFeed } from '../../transcript/feed';
import type { IssueLinks } from '../../transcript/model/model';
import { waitsForSlot } from '../../check-commands';
import { NO_CONTAINER, startedNoContainer } from './step-chart';

/** The documents of a visit from before events were kept, once each. The log, the review documents and, in a window that lists its commands, the checks result have their own place. */
function legacyDocuments(
  visit: StepView['visits'][number] | undefined,
  commands: boolean,
): StepView['visits'][number]['documents'] {
  const latest = new Map<string, StepView['visits'][number]['documents'][number]>();
  for (const item of visit?.documents ?? []) {
    if (item.kind !== 'log' && !item.kind.startsWith('review_') && !(commands && item.kind === 'checks') && item.body) {
      latest.set(item.kind, item);
    }
  }
  return [...latest.values()];
}

/** One button per check of the step: the shown one is filled, and a decided check takes the color of its decision. */
export function CheckButtons({
  shownChecks,
  check,
  setCheck,
}: {
  shownChecks: StepView['checks'];
  check: string | null;
  setCheck: (name: string) => void;
}): ReactElement | null {
  if (shownChecks.length === 0) {
    return null;
  }
  return (
    <Box sx={{ display: 'flex', gap: 1, flexWrap: 'wrap', mt: 2 }}>
      {shownChecks.map((item) => {
        const tone = item.decision === 'decision: ok' ? 'done' : item.decision === 'decision: return' ? 'returned' : '';
        return (
          <Button
            key={item.name}
            size="small"
            variant={item.name === check ? 'contained' : 'outlined'}
            onClick={() => setCheck(item.name)}
            sx={
              tone
                ? item.name === check
                  ? { bgcolor: statusColor(tone), '&:hover': { bgcolor: statusColor(tone) } }
                  : { color: statusColor(tone), borderColor: statusColor(tone) }
                : undefined
            }
          >
            {item.name} {item.decision?.replace('decision: ', '') ?? ''}
          </Button>
        );
      })}
    </Box>
  );
}

/** The log of a visit from before events were kept, as the messages the server read it into. */
export function LegacyLog({ messages }: { messages: LogMessage[] }): ReactElement {
  return (
    <Box sx={{ mt: 2, border: 1, borderColor: 'divider', borderRadius: 1, p: 1, minWidth: 0 }}>
      <Typography variant="caption" color="text.secondary">
        legacy: details not recorded
      </Typography>
      <Box sx={{ mt: 1, maxHeight: 520, overflow: 'auto' }}>
        <LogTranscript messages={messages} />
      </Box>
    </Box>
  );
}

/** The documents and exchanges of a visit from before events were kept. */
export function LegacyDocuments({
  runKey,
  visit,
  commands,
}: {
  runKey: string;
  visit: StepView['visits'][number] | undefined;
  commands: boolean;
}): ReactElement {
  return (
    <>
      {legacyDocuments(visit, commands).map((item) => (
        <Box key={item.kind} sx={{ mt: 2, minWidth: 0 }}>
          <Typography variant="caption" color="text.secondary">
            {item.kind}
          </Typography>
          <DocumentBody kind={item.kind} body={item.body} />
        </Box>
      ))}
      <Exchanges runKey={runKey} exchanges={visit?.exchanges ?? []} />
    </>
  );
}

/** Where the raw log of the agent of a visit is stored, and what the window shows beside it. */
function agentLogOf(
  runKey: string,
  step: string,
  visit: StepView['visits'][number] | undefined,
  filesRemoved: boolean,
): AgentLog {
  return {
    runKey,
    step,
    attemptId: visit?.attemptId ?? null,
    filesRemoved,
    running: visit?.status === 'running',
    exchanges: visit?.exchanges ?? [],
  };
}

/** The transcript of the step's events, and the agent log under it when the agent launched without being recorded. */
export function VisitFeed({
  runKey,
  events,
  issues,
  interruptions,
  step,
  visit,
  filesRemoved,
  role,
  commands,
  now,
  restarted,
}: {
  runKey: string;
  events: StepEvent[] | null;
  issues: IssueLinks;
  interruptions: ReadonlyMap<string, InterruptionNote>;
  step: string;
  visit: StepView['visits'][number] | undefined;
  filesRemoved: boolean;
  role?: AgentRole | null;
  commands?: CheckCommandView[];
  now: number;
  restarted: boolean;
}): ReactElement {
  const recorded = events !== null && events.length > 0;
  const agentStep = Boolean(visit?.model) || (visit?.exchanges.length ?? 0) > 0;
  const launched = events?.some((event) => event.kind === 'agent.launched') ?? false;
  const agent = agentLogOf(runKey, step, visit, filesRemoved);
  return (
    <>
      {events === null || recorded ? (
        <TranscriptFeed
          runKey={runKey}
          events={events}
          issues={issues}
          interruptions={interruptions}
          agent={agentStep ? agent : null}
          role={role}
          live={visit?.status === 'running'}
          now={now}
          activities={commands === undefined}
          waitsForSlot={waitsForSlot(commands)}
          note={startedNoContainer(visit, restarted) ? NO_CONTAINER : undefined}
        />
      ) : null}
      {recorded && agentStep && !launched ? <AgentLogPanel agent={agent} tools={false} open /> : null}
    </>
  );
}
