import type { PlanRevision } from '../../contract/backlog/plan-chat';
import { isChecksReturn, isPipelineReturn } from '../follow-up';
import { handoffText, reviewReturn } from '../shared/visits/handoff';
import type { FailedCommand } from '../../environment/project/types';
import { NEAR_TESTS_RULE } from '../shared/git-work/near-tests-rule';
import { TASK_SCOPE } from '../shared/requirement-reads/requirements-brief';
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

/** The planner's answer to a conflict question, as the lines that end a conflict prompt's body. */
function answerLines(answer: PlanChatEntry | null | undefined): string[] {
  if (!answer) return [];
  const { heading, body } = answerSection(answer);
  return [`${heading}:`, body];
}

export function rebaseConflictPrompt(input: {
  repo: string;
  files: string[];
  requirements: string;
  base: string;
  commit: string;
  answer?: PlanChatEntry | null;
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
    "A conflict in a lockfile or another file the package manager writes is not merged by hand: keep the new base's version of it, then run the package manager again for this branch's changes to its manifest.",
    'Do not run git.',
    'Do not push. Do not create a branch.',
    ...answerLines(input.answer),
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
  answer?: PlanChatEntry | null;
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
    'Do not run git.',
    'Do not push. Do not create a branch.',
    ...answerLines(input.answer),
    resultPromptFor(rebaseResolution, null),
  ].join('\n');
}

/** The prompt that resolves a conflict only the code host reports: git itself found none when the server moved the branch. */
export function hostConflictPrompt(input: {
  repos: string[];
  conflict: string;
  requirements: string;
  base: string;
  answer?: PlanChatEntry | null;
}): string {
  return [
    `The code host reports a conflict for the merge request of this branch in ${input.repos.join(', ')}:`,
    input.conflict,
    `The server moved the branch onto the base (${input.base}) and nothing conflicted in git.`,
    "Change only this branch's files so that the merge request merges cleanly into its base.",
    'Requirements:',
    input.requirements.trim(),
    'Do not run git.',
    'Do not push. Do not create a branch.',
    ...answerLines(input.answer),
    resultPromptFor(rebaseResolution, null),
  ].join('\n');
}

const EDIT_TOOLS_RULE =
  "Change files with the runtime's own edit and write tools, and read them with its read tool. Use the shell to run commands, not to rewrite files.";
const RERUN_RULE =
  'On a return from the checks step, or a pipeline return whose failed job names a command the project also runs as a check, the failed commands come with it. Rerun each failed command in the sandbox after the change, and end only when it passes. When it cannot pass, `summary` says which command still fails and why.';

const REJECTED_LINE =
  'For each finding of this code review you do not fix, add an entry to `rejected`: the reviewer name the return gives, the finding, and why it does not hold here. A finding you fix gets no entry.';

/** True when the return notes are a code review return, which the step may answer with `rejected`. */
function answersReview(notes: string | null): boolean {
  return reviewReturn(notes) && !isChecksReturn(notes);
}

/** What a pass is told of the renders it may ask for, when its plan touches a screen of the project. */
function renderLines(offer: Pick<RenderOffer, 'pages' | 'references' | 'looks'>): string[] {
  return [
    `The checklist touches these screens: ${offer.pages.join(', ')}. Name them in \`render\` to have the server render them: it sends you the PNG paths under ${briefFolderPath('images')} in this chat. Open each image, correct the look, and ask again when you changed it. At most ${RENDER_REQUESTS_PER_VISIT} renders are made in a visit. Never start a browser of your own.`,
    ...(offer.references.length > 0
      ? ['Reference images to compare with:', ...offer.references.map((path) => `- ${path}`)]
      : []),
    ...lookLines(offer.looks),
  ];
}

/** What a pass is told of a page it builds from a mockup its own plan drew or from an approved picture: that page's look is judged against it. */
function lookLines(looks: RenderOffer['looks']): string[] {
  if (looks.length === 0) {
    return [];
  }
  const pictured = looks.some((look) => look.pictures);
  return [
    pictured
      ? 'This change builds these pages from a mockup its plan drew or from a picture the person approved, so their look is judged against it:'
      : 'This change builds these pages from a mockup its plan drew, so their look is judged against it:',
    ...looks.flatMap(({ page, renders, pictures }) =>
      renders.length > 0
        ? renders.map(
            (render) =>
              `- ${page}, ${render.width}x${render.height}, ${render.scheme}: ${pictures ? 'approved picture' : 'mockup render'} ${render.path}`,
          )
        : [`- ${page}: the mockup has no render yet`],
    ),
    pictured
      ? 'Compare each render with the mockup render or the approved picture of the same size and scheme by look, as the Screens section of your skill says; correct every visible difference.'
      : 'Compare each render with the mockup render of the same size and scheme by look, as the Screens section of your skill says; the data is the same and one renderer draws both, so correct every visible difference.',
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
    'Fix the cause, run each failed command again in the sandbox, and end only when it passes. When it cannot pass, say in the summary which command still fails and why.',
    '',
    resultPromptFor(implementation, received),
  ].join('\n');
}

/** The `Plan amendment` section of an implement pass: only the items the plan added or changed since the last pass. */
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
    'Implement this approved checklist in the mounted worktree. Read a file before editing it.',
    'Do only that checklist. Context from earlier may change how an item is done. Do not start work that belongs to another ticket.',
    'A pipeline return outranks the approved checklist. So do instructions a person added after the checklist was approved. If the fix contradicts an item, do the fix.',
    'When an item changes, send the full corrected checklist in `plan`. Without a contradiction, leave `plan` out.',
    'Do not start a service. Do not commit. Do not create a branch.',
    NEAR_TESTS_RULE,
    EDIT_TOOLS_RULE,
    RERUN_RULE,
    'Write the smallest change that does the checklist. Keep to the structure and patterns already in the tree, and keep it clean, simple, and straightforward: DRY, KISS, SOLID. Favor clear, well-factored code over clever or cramped code: each function, module, and layer has one clear responsibility. Reach for an abstraction when it makes the code clearer and matches how the tree is already organized; do not add a file, helper, or layer that does not earn its place or that the task does not need. When a change leaves a component, file, export, import, comment, or commented-out code with no remaining use, remove that leftover in the same change. Keep the behavior complete and reliable: the cases the requirement names work, and errors are handled the way the tree already handles them. Cover the change with tests in the style the tree already uses.',
    '',
    'Plan:',
    plan.trim(),
  ];
  if (notes?.trim()) {
    lines.push('', notes.trim(), '');
    lines.push(
      isPipelineReturn(notes)
        ? 'A pipeline return is a test that failed on this commit. Change the code or that test. Do not leave the files as they are. Do not add a mechanism it did not name.'
        : 'The return is one list. Fix what it names, and do not undo what it says holds. Do not add a mechanism it did not name. In the summary, say that behavior now holds.',
    );
  }
  for (const { heading, body } of context) {
    lines.push('', `${heading}:`, body.trim());
  }
  const ask = implementAsk(notes, subtask, offer);
  lines.push(...(ask.lines.length > 0 ? ['', ...ask.lines] : []), '', resultTextFor(ask, received));
  return lines.join('\n');
}

const CHECK_FAILED_LINE = 'The server check below failed on your files. Run it, fix the cause, run it again.';

export function implementImproveFollowUp(notes: string | null, received: string | null, subtask = false): string {
  const lines = [
    'Check the change for logical and technical gaps and fix only those. Start from the files this change touched. Open another file only to follow a call from the change or a test the return names. Do not sweep the tree with grep. When there is no gap and no command came back red, leave the files. A pipeline return changes the code or the failed test. Do not leave them. Do not widen the change. Do not implement a linked ticket.',
    TASK_SCOPE,
    NEAR_TESTS_RULE,
    EDIT_TOOLS_RULE,
    RERUN_RULE,
    'Do not start a service, a database, or the application. Do not run `git commit`, `git push`, or `git add -A`. Do not create a branch.',
    'A pipeline return outranks the approved checklist. So do instructions a person added after the checklist was approved. If the fix contradicts an item, do the fix.',
    'When an item changes, send the full corrected checklist in `plan`. Without a contradiction, leave `plan` out.',
    'When this pass changed the files, fill `implementation`. When nothing changed and the return is not a pipeline failure, leave `implementation` empty.',
  ];
  const returned = notes?.trim();
  if (returned) {
    lines.push('', 'Why this returned:');
    if (returned.startsWith('## checks')) {
      lines.push(CHECK_FAILED_LINE);
    }
    lines.push(returned, '');
  }
  const ask = implementImproveAsk(returned ?? null, subtask);
  lines.push(...ask.lines, resultTextFor(ask, received));
  return lines.join('\n');
}
