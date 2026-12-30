import type { PlanRevision } from '../../contract/backlog/plan-chat';
import { isChecksReturn, isPipelineReturn } from '../follow-up';
import { handoffText, reviewReturn } from '../shared/visits/handoff';
import type { FailedCommand } from '../../environment/project/types';
import { sharedSkillText } from '../shared/prompts/shared-skill-text';
import { skillSection } from '../shared/prompts/skill-prompt';
import { implementation, implementationFor } from '../../agent-result/definitions/implementation/implementation';
import { implementationImproveFor } from '../../agent-result/definitions/implementation/improve';
import type { ResultDefinition } from '../../agent-result/result-definition';
import { rebaseResolution } from '../../agent-result/definitions/implementation/rebase-resolution';
import { resultPromptFor } from '../../agent-result/result-prompt';
import type { PlanChatEntry } from '../../contract/backlog/plan-chat';
import { answerSection } from './asking/question';
import { RENDER_REQUESTS_PER_VISIT } from '../shared/screens/render-rounds';
import type { RenderOffer } from './screen-renders';
import { briefFolderPath } from '../../core/files/brief-folders';
import { lookLabel, NO_SCREENSHOT } from '../shared/screens/look-pairs';

/** The planner's answers to a conflict question, as the lines that end a conflict prompt's body. */
function answerLines(answers: PlanChatEntry[] = []): string[] {
  if (answers.length === 0) return [];
  const { heading, body } = answerSection(answers, false);
  return [`${heading}:`, body];
}

/** The conflict agents get no skill, so the skill's rule for an agent image comes in from its shared file. */
function agentImageRule(): string {
  return sharedSkillText('implement/agent-image.md');
}

/** What only the conflict agents are told about the package manager and git, from its file of the implement skills. */
function conflictAgentRules(): string {
  return sharedSkillText('implement/conflict-agents.md');
}

export function rebaseConflictPrompt(input: {
  repo: string;
  files: string[];
  requirements: string;
  base: string;
  commit: string;
  answers?: PlanChatEntry[];
}): string {
  const files = input.files.length > 0 ? input.files.map((file) => `- ${file}`).join('\n') : '- (none listed)';
  return [
    `A rebase is in progress in ${input.repo}.`,
    `The new base is ${input.base}.`,
    `The commit being replayed is ${input.commit}.`,
    'Edit only these files:',
    files,
    'Requirements:',
    input.requirements.trim(),
    agentImageRule(),
    conflictAgentRules(),
    ...answerLines(input.answers),
    resultPromptFor(rebaseResolution, null),
  ].join('\n');
}

/** What the first line of ownConflictPrompt starts with: it tells the prompt apart from a rebase prompt. */
export const OWN_CONFLICT_LEAD = 'The feature branch is brought into this worktree of';

/** The prompt that resolves the conflict between the parent's own edits and the merged tasks on the feature branch. */
export function ownConflictPrompt(input: {
  repo: string;
  files: string[];
  conflict: string;
  requirements: string;
  handoff: string | null;
  answers?: PlanChatEntry[];
}): string {
  const files = input.files.length > 0 ? input.files.map((file) => `- ${file}`).join('\n') : '- (none listed)';
  return [
    `${OWN_CONFLICT_LEAD} ${input.repo} on top of the parent's own edits.`,
    input.conflict,
    "Bring the feature branch into this tree and keep both the parent's own edits and the merged tasks' changes. Where both changed the same lines, keep what each was for: the parent's edits answer the review notes in the handoff below, the tasks' changes are merged and green.",
    'Edit only these files:',
    files,
    'Requirements:',
    input.requirements.trim(),
    'Handoff:',
    handoffText(input.handoff).trim(),
    agentImageRule(),
    conflictAgentRules(),
    ...answerLines(input.answers),
    resultPromptFor(rebaseResolution, null),
  ].join('\n');
}

/** The prompt that resolves a conflict only the code host reports: git itself found none when the server moved the branch. */
export function hostConflictPrompt(input: {
  repos: string[];
  conflict: string;
  requirements: string;
  base: string;
  answers?: PlanChatEntry[];
}): string {
  return [
    `The code host reports a conflict for the merge request of this branch in ${input.repos.join(', ')}:`,
    input.conflict,
    `The server moved the branch onto the base (${input.base}) and nothing conflicted in git.`,
    "Change only this branch's files so that the merge request merges cleanly into its base.",
    'Requirements:',
    input.requirements.trim(),
    agentImageRule(),
    conflictAgentRules(),
    ...answerLines(input.answers),
    resultPromptFor(rebaseResolution, null),
  ].join('\n');
}

const REJECTED_LINE = 'For each finding of this code review you do not fix, add an entry to `rejected`.';

/** True when the return notes are a code review return, which the step may answer with `rejected`. */
function answersReview(notes: string | null): boolean {
  return reviewReturn(notes) && !isChecksReturn(notes);
}

/** The skill sections that the situation of a return needs: what a person or a check sent back, and what to do with it. */
function returnSections(skill: 'implement' | 'implement-improve', notes: string | null): string[] {
  const headings = isPipelineReturn(notes)
    ? ['A failed check or job', 'A pipeline return']
    : isChecksReturn(notes)
      ? ['A failed check or job']
      : answersReview(notes)
        ? ['A code review return']
        : [];
  return headings.map((heading) => skillSection(skill, heading));
}

/** What a pass is told of the renders it may ask for, when its plan touches a screen of the project. */
function renderLines(offer: Pick<RenderOffer, 'pages' | 'looks'>): string[] {
  return [
    `The checklist touches these screens: ${offer.pages.join(', ')}. Name them in \`render\` to have the server render them: it sends you the PNG paths under ${briefFolderPath('images')} in this chat. Open each image, correct the look, and ask again when you changed it. At most ${RENDER_REQUESTS_PER_VISIT} renders are made in a visit. Never start a browser of your own.`,
    ...lookLines(offer.looks),
  ];
}

/** What a pass is told of the pages it builds from approved pictures: each render is held against its picture and its screenshot. */
function lookLines(looks: RenderOffer['looks']): string[] {
  const renders = looks.flatMap(({ page, renders: pageRenders }) =>
    pageRenders.map(
      (render) =>
        `- ${lookLabel(page, render)}: approved picture ${render.path}; ${render.screenshot ? `screenshot ${render.screenshot}` : NO_SCREENSHOT}`,
    ),
  );
  if (renders.length === 0) {
    return [];
  }
  return [
    'This change builds these pages from approved pictures, so their look is judged against them:',
    ...renders,
    'Compare each render with the approved picture of the same size and scheme by look, as the Screens section of your skill says.',
  ];
}

/**
 * The result an implement pass sends, and the lines that ask for it. Only a code review return asks for `rejected`,
 * and only a plan that touches a screen of the project asks for `render`.
 */
export function implementAsk(
  notes: string | null,
  subtask = false,
  offer: RenderOffer | null = null,
): { definition: ResultDefinition; lines: string[] } {
  const review = answersReview(notes);
  return {
    definition: implementationFor({ subtask, review, render: offer !== null }),
    lines: [...(review ? [REJECTED_LINE] : []), ...(offer ? renderLines(offer) : [])],
  };
}

/** The same for an implement-improve pass. */
export function implementImproveAsk(
  notes: string | null,
  subtask = false,
): { definition: ResultDefinition; lines: string[] } {
  const review = answersReview(notes);
  return { definition: implementationImproveFor({ subtask, review }), lines: review ? [REJECTED_LINE] : [] };
}

/** The result text of a chat: full when the pass asks for `rejected`, which the chat's earlier result text lacks. */
export function resultTextFor(ask: { definition: ResultDefinition; lines: string[] }, received: string | null): string {
  return resultPromptFor(ask.definition, ask.lines.length > 0 ? null : received);
}

/** Sent after a turn that answered a checks return while the server's rerun of the failed commands is still red. */
export function checksStillRed(red: FailedCommand[], received: string | null): string {
  return [
    'The server ran the failed checks again after your turn, and they still fail:',
    ...red.map(({ repo, command, tail }) => `\n${repo}: ${command}\n${tail.trim()}`),
    '',
    skillSection('implement', 'A failed check or job'),
    '',
    resultPromptFor(implementation, received),
  ].join('\n');
}

/**
 * The `Plan amendment` section of an implement pass: only the items the plan added or changed since the last pass. A
 * revision that only changes the checked pages adds no line, since it has no added or changed item.
 */
export function planAmendment(revisions: readonly PlanRevision[]): { heading: string; body: string }[] {
  const lines = (label: string, items: string[]): string[] =>
    items.length > 0 ? [`${label}:`, ...items.map((item) => `- ${item}`)] : [];
  const body = [
    ...lines(
      'Added',
      revisions.flatMap((revision) => revision.added),
    ),
    ...lines(
      'Changed',
      revisions.flatMap((revision) => revision.changed),
    ),
  ];
  return body.length > 0
    ? [
        {
          heading: 'Plan amendment',
          body: [
            'The plan was amended after the last pass. Every other item is done: do only these, on the same branch.',
            ...body,
          ].join('\n'),
        },
      ]
    : [];
}

export function implementFollowUp(
  plan: string,
  notes: string | null,
  context: { heading: string; body: string }[],
  received: string | null,
  subtask = false,
  offer: RenderOffer | null = null,
): string {
  const lines = [
    'Implement this approved checklist in the mounted worktree.',
    'Do only that checklist.',
    '',
    'Plan:',
    plan.trim(),
  ];
  if (notes?.trim()) {
    lines.push('', notes.trim());
    for (const section of returnSections('implement', notes)) {
      lines.push('', section);
    }
  }
  for (const { heading, body } of context) {
    lines.push('', `${heading}:`, body.trim());
  }
  const ask = implementAsk(notes, subtask, offer);
  lines.push(...(ask.lines.length > 0 ? ['', ...ask.lines] : []), '', resultTextFor(ask, received));
  return lines.join('\n');
}

const CHECK_FAILED_LINE = 'The server check below failed on your files.';

export function implementImproveFollowUp(
  notes: string | null,
  received: string | null,
  subtask = false,
  context: { heading: string; body: string }[] = [],
): string {
  const lines = [
    'Go over the change in the working directory again and hand it over.',
    '',
    skillSection('implement-improve', 'The improve pass'),
  ];
  const returned = notes?.trim();
  if (returned) {
    lines.push('', 'Why this returned:');
    if (returned.startsWith('## checks')) {
      lines.push(CHECK_FAILED_LINE);
    }
    lines.push(returned);
    for (const section of returnSections('implement-improve', returned)) {
      lines.push('', section);
    }
  }
  for (const { heading, body } of context) {
    lines.push('', `${heading}:`, body.trim());
  }
  if (returned || context.length > 0) {
    lines.push('');
  }
  const ask = implementImproveAsk(returned ?? null, subtask);
  lines.push(...ask.lines, resultTextFor(ask, received));
  return lines.join('\n');
}
