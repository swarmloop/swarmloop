'use client';

import { useRef, type ReactElement } from 'react';
import { MarkdownBody } from '../../../../components/ui/markdown-body';
import type { CheckCommandView, StepView } from '@contract/api';
import type { InterruptionNote } from '@contract/states/interruption';
import type { PlanRevision } from '@contract/backlog/plan-chat';
import type { StepEvent } from '@contract/steps/step-events';
import { PlanRevisionContext } from '../../conversation/entries/revision-marks';
import type { AgentRole } from '../../transcript/cards/agent-card';
import type { IssueLinks } from '../../transcript/model/model';
import { CheckCommands } from './check-commands';
import { CheckButtons, LegacyDocuments, LegacyLog, VisitFeed } from './step-document-parts';
import { StepChart } from './step-chart';
import type { RunFilesView } from '@contract/documents/run-files';

/** The note of each interrupted attempt. The map keeps its identity while the notes are the same, as the visits are copied on every live update. */
function useStableNotes(visits: StepView['visits'] | undefined): ReadonlyMap<string, InterruptionNote> {
  const previous = useRef(new Map<string, InterruptionNote>());
  const notes = new Map<string, InterruptionNote>();
  for (const item of visits ?? []) {
    if (item.attemptId && item.interruption) {
      notes.set(item.attemptId, item.interruption);
    }
  }
  const same =
    notes.size === previous.current.size &&
    [...notes].every(([attemptId, note]) => previous.current.get(attemptId) === note);
  if (!same) {
    previous.current = notes;
  }
  return previous.current;
}

export function StepDocuments({
  runKey,
  files,
  events,
  issues,
  shownChecks,
  check,
  setCheck,
  visit,
  visits,
  step,
  filesRemoved,
  logs,
  document,
  role,
  commands,
  now = 0,
  restarted = false,
  planRevision = null,
}: {
  runKey: string;
  files: RunFilesView;
  /** What the step recorded: null while it is read, empty for a visit from before events were kept. */
  events: StepEvent[] | null;
  /** The issues of the whole run, for the link from a card to the window the issue came from. */
  issues: IssueLinks;
  shownChecks: StepView['checks'];
  check: string | null;
  setCheck: (name: string) => void;
  visit: StepView['visits'][number] | undefined;
  /** The visits of the step, for the notes of the attempts that were interrupted. */
  visits?: StepView['visits'];
  /** The step the visit belongs to, which names its raw log. */
  step: string;
  /** The run's old files were removed: the full transcript and the resource samples are gone. */
  filesRemoved: boolean;
  logs: string;
  document: string;
  /** The role and tier of the step's agent, from its descriptor. */
  role?: AgentRole | null;
  /** The check commands of the visit, for the checks step. */
  commands?: CheckCommandView[];
  now?: number;
  /** The server restarted while the visit's agent kept running: nothing samples its container. */
  restarted?: boolean;
  /** For the plan step: the latest plan change, whose added and changed items the plan checklist marks. */
  planRevision?: PlanRevision | null;
}): ReactElement {
  const interruptions = useStableNotes(visits);
  const recorded = events !== null && events.length > 0;
  const legacy = events?.length === 0;
  return (
    <PlanRevisionContext.Provider value={planRevision}>
      <CheckButtons shownChecks={shownChecks} check={check} setCheck={setCheck} />
      <StepChart
        visit={visit}
        total={commands !== undefined}
        restarted={restarted}
        feed={events === null || recorded}
        filesRemoved={filesRemoved}
      />
      {commands ? <CheckCommands runKey={runKey} files={files} commands={commands} visit={visit} now={now} /> : null}
      <VisitFeed
        runKey={runKey}
        events={events}
        issues={issues}
        interruptions={interruptions}
        step={step}
        visit={visit}
        filesRemoved={filesRemoved}
        role={role}
        commands={commands}
        now={now}
        restarted={restarted}
      />
      {legacy && logs ? <LegacyLog logs={logs} /> : null}
      {document ? <MarkdownBody text={document} /> : null}
      {legacy ? <LegacyDocuments runKey={runKey} visit={visit} commands={commands !== undefined} /> : null}
    </PlanRevisionContext.Provider>
  );
}
