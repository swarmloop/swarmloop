import { readdirSync, readFileSync } from 'fs';
import { join } from 'path';
import { DEFAULT_LANGUAGE, languageOf } from '../../../contract/views/agent/languages';
import type { SandboxMount } from '../../../core/files/sandbox-mount';
import { SwarmloopError } from '../../../core/errors/swarmloop-error';
import { BACKLOG_ACTIONS_MARK, backlogActionsText } from './backlog-actions-text';
import { NEAR_TESTS_MARK, NEAR_TESTS_RULE } from '../git-work/near-tests-rule';
import {
  PLANNER_CORE_MARK,
  PLANNER_CORE_SECTION_MARK,
  plannerCore,
  plannerCoreSection,
} from '../planning/planner-core';
import { READING_WITH_A_READER_MARK, readingWithAReader } from '../requirement-reads/reader-asking';
import { SHARED_SKILL_MARK, sharedSkillText } from './shared-skill-text';
import { alsoReadLine, skillFileReads, STAY_LINE_START } from '../requirement-reads/outside-reads';
import type { OutsideRead } from '../requirement-reads/outside-reads';
import { requirementsBrief } from '../requirement-reads/requirements-brief';

/** The name a prompt gives a mounted repository. */
export function mountLabel(names: string[], mount: SandboxMount, index: number): string {
  return mount.containerPath.startsWith('/work/')
    ? mount.containerPath.slice('/work/'.length)
    : (names[index] ?? names[0] ?? 'work');
}

export function workingDirectoryBlock(names: string[], mounts: SandboxMount[], reads: OutsideRead[] = []): string {
  const labeled = mounts.map((mount, index) => ({
    name: mountLabel(names, mount, index),
    path: mount.containerPath,
    state: sourceState(mount.hostPath),
  }));
  const stay = (where: string): string[] => [
    ...(reads.length > 0 ? [alsoReadLine(reads)] : []),
    `${STAY_LINE_START}${where}. Do not open .git. Do not read the home directory, /opt, /proc, transcripts, or CLI files.`,
  ];
  if (labeled.length === 1) {
    const only = labeled[0];
    return [`The only working directory is ${only.path} (${only.name}). ${only.state}`, ...stay('it')].join('\n');
  }
  const lines = labeled.map((item) => `- ${item.name} at ${item.path}. ${item.state}`);
  return ['Working directories, and nowhere else:', ...lines, ...stay('these paths')].join('\n');
}

export const LOCAL_RUN_RULE =
  'Do not start a service, a database, or the application. Do not run tests on this machine.';

export const PLAN_EXECUTION_RULE = [
  'The execution limits of this planning stage apply only to your current tools and actions.',
  'Do not copy these stage-local limits into the implementation checklist or turn them into project requirements.',
  'Plan the checks the change needs. Implementation uses its own execution environment to decide which commands can run locally.',
  'When revising an existing checklist, remove inherited planning-stage execution limits, but preserve explicit restrictions in the original task or later user instructions.',
].join(' ');

/** The rule that starts every launch: the language of the person it is for, and what stays in English whatever it is. */
export function agentLanguageRule(code?: string): string {
  const { code: found, english } = languageOf(code);
  const writing = `Write in ${english}, even when the request is in another language.`;
  return found === DEFAULT_LANGUAGE
    ? writing
    : `${writing} Code, comments, documentation and every other file in a repository, commit messages, and the \`change\` of a result are in English, unless the project's own rules name another language.`;
}

export const AGENT_FOREGROUND_RULE =
  'Run every command in the foreground and wait for it. When your answer ends, the process ends.';

function sourceState(hostPath: string): string {
  try {
    const entries = readdirSync(hostPath).filter((name) => name !== '.git');
    return entries.length === 0 ? 'It has no source files.' : 'It has source files.';
  } catch {
    return 'It has no source files.';
  }
}

/** A line that is a mark stands for its shared text; any other line stays. */
function markedText(line: string, planTool: boolean): string {
  if (line.startsWith(SHARED_SKILL_MARK) && line.endsWith(']')) {
    return skillText(sharedSkillText(line.slice(SHARED_SKILL_MARK.length, -1)), planTool);
  }
  if (line === NEAR_TESTS_MARK) {
    return NEAR_TESTS_RULE;
  }
  if (line === PLANNER_CORE_MARK) {
    return plannerCore();
  }
  if (line.startsWith(PLANNER_CORE_SECTION_MARK) && line.endsWith(']')) {
    return plannerCoreSection(line.slice(PLANNER_CORE_SECTION_MARK.length, -1));
  }
  if (line === BACKLOG_ACTIONS_MARK) {
    return backlogActionsText();
  }
  return line === READING_WITH_A_READER_MARK ? readingWithAReader() : line;
}

/**
 * Keeps a `[plan tool] ` line only for a runtime with a plan tool and a `[no plan tool] ` line only for one without.
 * A `[near tests rule]` line becomes the near-tests rule, a `[planner core]` line the planners' core text and a
 * `[reading with a reader]` line the text of the agents that have a reader, and a `[backlog actions]` line the list of
 * the actions of a backlog turn. A `[planner core: <heading>]` line becomes that one section of the core text.
 * A `[shared: <path>]` line becomes the text of the file `skills/<path>`, read the same way, so its own marks and
 * plan-tool lines resolve too.
 */
export function skillText(raw: string, planTool: boolean): string {
  const kept: string[] = [];
  for (const line of raw.split('\n')) {
    if (line.startsWith(PLAN_TOOL_MARK)) {
      if (planTool) {
        kept.push(line.slice(PLAN_TOOL_MARK.length));
      }
    } else if (line.startsWith(NO_PLAN_TOOL_MARK)) {
      if (!planTool) {
        kept.push(line.slice(NO_PLAN_TOOL_MARK.length));
      }
    } else {
      kept.push(markedText(line, planTool));
    }
  }
  return kept.join('\n');
}

const PLAN_TOOL_MARK = '[plan tool] ';
const NO_PLAN_TOOL_MARK = '[no plan tool] ';

/** The prompt of the reader that an agent with a helper launches: its own skill, read as the other skills are. */
export function readerPrompt(): string {
  const file = join(__dirname, '../../../../../skills', 'reader', 'SKILL.md');
  try {
    return skillText(readFileSync(file, 'utf8'), true).trimEnd();
  } catch {
    throw new SwarmloopError('reader skill is missing');
  }
}

/** The `## Screens` section of a skill, up to the next heading or the end. */
const SCREENS_SECTION = /^## Screens\n[\s\S]*?(?=^## |(?![\s\S]))/m;

/** The section of a skill that is for the chat with a person. A first prompt does not carry it. */
const ANSWER_HEADING = '## Answer a person';

/** The text under a `##` heading of a skill, up to the next heading. Empty when the skill has none. */
export function skillSection(skill: string, heading: string): string {
  const file = join(__dirname, '../../../../../skills', skill, 'SKILL.md');
  let text: string;
  try {
    text = skillText(readFileSync(file, 'utf8'), true);
  } catch {
    throw new SwarmloopError(`${skill} skill is missing`);
  }
  const start = text.split(new RegExp(`^## ${heading}$`, 'm'))[1];
  return (start?.split(/^## /m)[0] ?? '').trim();
}

/** What of a skill an agent is given: the `## Split` and `## Screens` sections only when the run needs them, and the plan-tool lines of its runtime. */
export interface SkillRender {
  split?: boolean;
  planTool?: boolean;
  /** The project names screens: the skill keeps its `## Screens` section. */
  screens?: boolean;
}

/** The skill as an agent reads it, without the section for a chat with a person. */
function renderedSkill(skill: string, options: SkillRender): string {
  const file = join(__dirname, '../../../../../skills', skill, 'SKILL.md');
  let text = '';
  try {
    text = skillText(readFileSync(file, 'utf8'), options.planTool ?? true);
  } catch {
    throw new SwarmloopError(`${skill} skill is missing`);
  }
  // The `## Split` section of a skill is for a run that may split. Any other run reads the text before it.
  const first = text.split(new RegExp(`^${ANSWER_HEADING}$`, 'm'))[0] ?? text;
  const whole = options.split ? first : (first.split(/^## Split$/m)[0] ?? first);
  return options.screens ? whole : whole.replace(SCREENS_SECTION, '');
}

/** The agent's instructions for a role: its rendered skill, then the project's rules, one section each. */
export function skillInstructions(
  skill: string,
  options: SkillRender & { rules?: { heading: string; body: string }[] } = {},
): string {
  const rules = (options.rules ?? []).flatMap((rule) => ['', `${rule.heading}:`, rule.body.trimEnd()]);
  return [renderedSkill(skill, options).trimEnd(), ...rules].join('\n');
}

/** The message of a visit with a role's skill: where the agent works, its requirements and the visit's own sections. */
export function skillMessage(
  skill: string,
  requirements: string,
  names: string[],
  sections: { heading: string; body: string }[] = [],
  mounts: SandboxMount[] = [],
  options: SkillRender & { deferExecutionRules?: boolean; reads?: OutsideRead[] } = {},
): string {
  const reads = [...(options.reads ?? []), ...skillFileReads(renderedSkill(skill, options))];
  const where =
    mounts.length > 0
      ? workingDirectoryBlock(names, mounts, reads)
      : ['Worktrees:', ...names.map((name) => `- ${name}`), ...(reads.length > 0 ? [alsoReadLine(reads)] : [])].join(
          '\n',
        );
  const parts = [
    where,
    ...(options.deferExecutionRules ? [] : ['', LOCAL_RUN_RULE]),
    '',
    'Requirements:',
    requirementsBrief(requirements),
  ];
  for (const section of sections) {
    parts.push('', `${section.heading}:`, section.body.trimEnd());
  }
  return parts.join('\n');
}
