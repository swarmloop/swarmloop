import { OWN_CONFLICT_LEAD } from '../steps/implement/implement.prompts';
import { PERSON_WORDS } from '../steps/plan/plan.prompts';
import { skillSection } from '../steps/shared/prompts/skill-prompt';
import { CODE_REVIEWERS } from '../contract/steps/steps';
import { REVIEW_SECTIONS } from '../agent-result/definitions/review';
import type { AgentRunResult } from '../agent/run/result';
import type { KillReason } from '../agent/limits/limits';
import type { LimitHit } from '../integrations/agent-runtime/runtime-limit';
import type { ModelHostOutage } from '../integrations/agent-runtime/runtime-outage';
import type { SessionSlot } from '../agent/run/input';
import { leaveSession } from './leave-session';

/** A result for a launch that never started. */
export function emptyResult(killReason: KillReason, exitCode: number, calls: number, now: string): AgentRunResult {
  return {
    responseText: '',
    chatId: null,
    tokensIn: 0,
    tokensOut: 0,
    usd: 0,
    killReason,
    exitCode,
    output: '',
    resumed: false,
    calls,
    samples: [],
    durationMs: 0,
    startedAt: now,
    finishedAt: now,
  };
}

const FENCE = '```';

/** The research result of a run with nothing to ask, nothing at stake and no sibling to wait for. */
export const DEFAULT_RESEARCH = {
  summary: ['researched the change'],
  questions: [],
  impact: [],
  mechanisms: [],
  requirements: [{ id: 'R1', text: 'make the change' }],
};

/** The change every planner answer of the tests gives: its subject is the ticket summary the golden names carry. */
export const PLAN_CHANGE = { type: 'feat', subject: 'Ship the field' } as const;

/** The plan of a run that does not split and asks no one. */
const DEFAULT_PLAN = {
  summary: ['planned the change'],
  plan: ['do the change - files: a.ts - proof: a.spec.ts'],
  covers: [['R1']],
  change: PLAN_CHANGE,
};

/** The planner's reply to a person's message: it answers and keeps the plan. */
const DEFAULT_PLAN_REPLY = { reply: 'Noted.' };

/** The planner's reply when it takes a message in a turn of its own: it answers and the run stays as it is. */
const DEFAULT_OWN_TURN = { reply: 'Noted.' };

/** The review of that plan: it keeps the plan. */
const DEFAULT_PLAN_IMPROVE = {
  summary: ['checked the plan'],
  plan: [],
  change: PLAN_CHANGE,
};

/** The first pass of an implement step that was asked for nothing in particular. */
const DEFAULT_IMPLEMENT = { implementation: ['changed the field'], summary: ['implemented the plan'] };

/** The second pass leaves the first one as it was. */
const DEFAULT_IMPLEMENT_IMPROVE = { summary: ['checked the first pass'] };

/** An agent that resolved the conflict of a rebase. */
const DEFAULT_REBASE = { summary: ['resolved the rebase'] };

/** A reviewer that passes the change. */
const DEFAULT_REVIEW = { decision: 'ok', review: 'reviewed the change', summary: ['reviewed the change'] };

/** The report of three reviews that all passed. */
const DEFAULT_REPORT = {
  line: 'The field is changed.',
  done: ['changed the field'],
  worthALook: [],
  notes: Object.fromEntries(CODE_REVIEWERS.map((name) => [name, 'every check is ok'])),
  risk: 'low',
  riskReason: 'a small change',
};

/** The `sections` of a reviewer, given by its name or its step, that has named sections: each answered as checked. Nothing for any other reviewer. */
export function checkedSections(reviewer: string): { sections?: Record<string, string> } {
  const sections = REVIEW_SECTIONS[reviewer.replace('code-review-', '')];
  return sections ? { sections: Object.fromEntries(sections.map((section) => [section, 'checked'])) } : {};
}

/** A reviewer that passes the change: the one with named sections answers each as checked. */
const passingReview = (name: string): Record<string, unknown> => ({ ...DEFAULT_REVIEW, ...checkedSections(name) });

/** The requirements reviewer marks the one requirement the default research lists. */
const DEFAULT_REQUIREMENTS_REVIEW = {
  ...DEFAULT_REVIEW,
  requirements: [{ id: 'R1', status: 'met', note: 'the change does it' }],
};

/** A backlog planner turn that has nothing to say and nothing to do. */
const DEFAULT_BACKLOG_TURN = { say: '', actions: [] };

const DEFAULT_ANSWERS: Record<string, unknown> = {
  ...Object.fromEntries(CODE_REVIEWERS.map((name) => [`code-review-${name}`, passingReview(name)])),
  'code-review-requirements': DEFAULT_REQUIREMENTS_REVIEW,
  'code-review-report': DEFAULT_REPORT,
  research: DEFAULT_RESEARCH,
  plan: DEFAULT_PLAN,
  'plan-turn': DEFAULT_OWN_TURN,
  'plan-improve': DEFAULT_PLAN_IMPROVE,
  implement: DEFAULT_IMPLEMENT,
  'implement-improve': DEFAULT_IMPLEMENT_IMPROVE,
  rebase: DEFAULT_REBASE,
  'backlog-plan': DEFAULT_BACKLOG_TURN,
};

/** The final text of an agent that ends with its result block: prose for people, a blank line, then the block. */
export function resultAnswer(prose: string, value: unknown): string {
  return `${prose}\n\n${FENCE}json\n${JSON.stringify(value)}\n${FENCE}`;
}

/**
 * The script a launch belongs to: a conflict resolution is the implement step's agent, and has its own script,
 * `rebase`; the planner's turn on a message while no step runs is no step, and has its own script, `plan-turn`.
 */
function scriptOf(input: { step: string; prompt?: string }): string {
  if (input.step === 'plan' && input.prompt?.includes(skillSection('plan', 'No step runs'))) return 'plan-turn';
  const resolving = input.prompt?.includes('The commit being replayed is') || input.prompt?.includes(OWN_CONFLICT_LEAD);
  return input.step === 'implement' && resolving ? 'rebase' : input.step;
}

/** One answer of a script: a value that becomes a result block, the raw text of the answer, a usage limit reached, or a model host that did not answer. */
export type ScriptedAnswer =
  { block: unknown; prose?: string } | { text: string } | { limit: LimitHit } | { outage: ModelHostOutage };

/** A scripted block of a reviewer that has named sections, with its sections `checked` unless the script gave them. */
function withSections(script: string, block: unknown): unknown {
  return block && typeof block === 'object' && !('sections' in block)
    ? { ...block, ...checkedSections(script) }
    : block;
}

function textOf(answer: ScriptedAnswer, script: string): string {
  if ('limit' in answer) return 'limit';
  if ('outage' in answer) return 'outage';
  return 'text' in answer ? answer.text : resultAnswer(answer.prose ?? 'Done.', withSections(script, answer.block));
}

/**
 * A fake `AGENT_RUNNER` that answers every launch with a result block. It records the steps it ran, like
 * `ScriptedFakeAgentRunner`, and the prompt of each launch. A step's script is answered in order, then the step's
 * default value (every step that has one, and the planner's turn on a message: research, plan, plan-improve, implement, implement-improve, rebase, backlog-plan, each code reviewer and the report) is answered for every later launch, so a spec scripts only the answers it cares about.
 */
export class BlockAgentRunner {
  readonly steps: string[] = [];
  readonly prompts: {
    step: string;
    prompt: string;
    instructions: string;
    freshPrompt?: string;
    epicKeys?: string[];
  }[] = [];
  private readonly scripts: Map<string, ScriptedAnswer[]>;
  private readonly defaults: Record<string, unknown>;

  constructor(scripts: Record<string, ScriptedAnswer[]> = {}, defaults: Record<string, unknown> = {}) {
    this.defaults = { ...DEFAULT_ANSWERS, ...defaults };
    this.scripts = new Map(Object.entries(scripts).map(([step, answers]) => [step, [...answers]]));
  }

  async run(input: {
    step: string;
    prompt?: string;
    instructions?: string;
    freshPrompt?: string;
    sessionFile?: SessionSlot;
    root?: string;
    resultName?: string;
    resumeChatId?: string | null;
    runKey?: string;
    chatKey?: string;
    epicKeys?: string[];
  }): Promise<AgentRunResult> {
    const script = scriptOf(input);
    if (script !== 'plan-turn') this.steps.push(script);
    this.prompts.push({
      step: script,
      prompt: input.prompt ?? '',
      instructions: input.instructions ?? '',
      freshPrompt: input.freshPrompt,
      epicKeys: input.epicKeys,
    });
    const next = this.scripts.get(script)?.shift();
    const asked =
      script === 'plan' && input.prompt?.includes(PERSON_WORDS) ? DEFAULT_PLAN_REPLY : this.defaults[script];
    const answer = next ?? { block: asked ?? {} };
    const now = new Date(0).toISOString();
    const chatId = `chat-${input.step}`;
    if (input.root) await leaveSession(input, chatId, input.root);
    return {
      ...emptyResult('time', 0, 1, now),
      ...('limit' in answer ? { limit: answer.limit } : {}),
      ...('outage' in answer ? { outage: answer.outage } : {}),
      killReason: null,
      tokensIn: 10,
      tokensOut: 5,
      responseText: textOf(answer, script),
      chatId,
    };
  }
}

/** The stored log of a reviewer that answered with a decision: its final message with the result block, then its exit line. */
export function reviewLog(decision: 'ok' | 'return', prose = 'notes', reviewer = 'requirements'): string {
  const answer = resultAnswer(prose, { decision, review: prose, summary: [prose], ...checkedSections(reviewer) });
  return `${JSON.stringify({ type: 'result', result: answer })}\nprocess exited 0\n`;
}
