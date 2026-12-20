import type { ReactElement } from 'react';
import Box from '@mui/material/Box';
import type { StepEvent } from '@contract/steps/step-events';
import { duration, money, tokens } from '../../../../lib/format/format';
import { AgentLogPanel, type AgentLog } from '../agent-log';
import { Bubble } from '../bubble';
import { SPACE } from '../tokens';
import type { AgentBubble } from '../model/model';

function size(chars: number): string {
  return `${(chars / 1000).toFixed(1)}k`;
}

/** `Context: prompt 2.3k chars, requirements 0.4k`, with the mount as the workspace and the cut parts named. */
export function contextText(context: NonNullable<AgentBubble['context']>): string {
  const sections = context.sections.map(
    (section, index) => `${section.heading.toLowerCase()} ${size(section.size)}${index === 0 ? ' chars' : ''}`,
  );
  const workspace = context.artifacts.map((path) => `workspace: ${path.split('/').filter(Boolean).at(-1) ?? path}`);
  const cut = context.cut.map((item) => `cut: ${item.what} ${size(item.size)}`);
  return `Context: ${[...sections, ...workspace, ...cut].join(', ')}`;
}

/** What the step's agent could use: a `read` or `plan` step has no way to write. */
const TOOLS_TEXT: Record<string, string> = {
  read: 'read, search, Bash',
  plan: 'read, search, Bash, skills',
  write: 'all',
};

/** The role and tier of the step's agent, from the step descriptor. */
export type AgentRole = { role?: 'plan' | 'implement' | 'review'; tier?: 'main' | 'subtask' };

/** `role · runtime · model`, plus `subtask` for a run with a parent. */
function agentLine(role: AgentRole | null, launched: { runtime: string; model: string }): string {
  return [role?.role, launched.runtime, launched.model, role?.tier === 'subtask' ? 'subtask' : null]
    .filter(Boolean)
    .join(' · ');
}

/** `role · runtime · model · chat`: who ran, and whether it went on in the chat of an earlier launch. */
export function launchLine({ launched, session }: AgentBubble, role: AgentRole | null): string {
  const chat =
    launched.resumed || session?.session === 'same chat'
      ? 'resumed chat'
      : `new chat: ${session?.reason ?? 'no stored chat'}`;
  return `${agentLine(role, launched)} · ${chat}`;
}

/** One launch of an agent: who ran and in what chat, the raw log and the exchanges, and what it cost. */
export function AgentCard({
  bubble,
  agent,
  role = null,
}: {
  bubble: AgentBubble;
  agent: AgentLog | null;
  role?: AgentRole | null;
}): ReactElement {
  const { launched, finished, work } = bubble;
  const hasTools = work.some((item) => item.kind === 'agent.tool');
  const noTools = finished !== null && work.length > 0 && !hasTools;
  const spent = finished
    ? [
        duration(Date.parse(finished.occurredAt) - Date.parse(launched.occurredAt)),
        `${tokens(finished.tokensIn)} in`,
        `${tokens(finished.tokensOut)} out`,
        money(finished.usd),
      ].join(' · ')
    : 'running';
  return (
    <Bubble side="left" title="Agent" type="agent" running={finished === null} meta={spent}>
      <div>{launchLine(bubble, role)}</div>
      {TOOLS_TEXT[launched.tools] ? <div>{`tools: ${TOOLS_TEXT[launched.tools]}`}</div> : null}
      {noTools ? (
        <Box
          sx={{ mt: SPACE.group, color: 'text.secondary' }}
        >{`tool details not available from ${launched.runtime}`}</Box>
      ) : null}
      {agent ? <AgentLogPanel agent={agent} tools={hasTools} /> : null}
    </Bubble>
  );
}

/** The stop of an agent that was killed. It is a problem card, so the cause is in words. */
export function KillCard({ event }: { event: Extract<StepEvent, { kind: 'agent.finished' }> }): ReactElement {
  return (
    <Bubble
      side="left"
      title="Agent stopped"
      type="agent"
      meta={`${tokens(event.tokensIn)} in · ${tokens(event.tokensOut)} out · ${money(event.usd)}`}
    >
      {event.model} was stopped: {event.killReason}
    </Bubble>
  );
}
