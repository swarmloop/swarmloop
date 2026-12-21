import type { PerRepo } from '../../../git/per-repo';
import type { SandboxMount } from '../../../core/files/sandbox-mount';
import type { ImplementationResult } from '../../../agent-result/definitions/implementation/implementation';
import type { RuntimeName } from '../../../integrations/agent-runtime/runtime-name';
import type { PlanFields } from '../../../integrations/requirements-source/requirements-record';
import type { StarterExchange } from '../../shared/starters/starter-exchange';
import type { openWorkplace } from './workplace';
import type { resumableChat } from '../../../agent/run/session';
import type { readAnswer } from '../asking/question';
import type { Ask } from '../visit-prompt';
import type { RenderOffer } from '../screen-renders';

type Section = { heading: string; body: string };

/** What an implement visit starts from: the approved checklist, the repos and what earlier steps sent back. */
export interface VisitStart {
  key: string;
  current: PlanFields | null;
  plan: string;
  names: string[];
  mounts: SandboxMount[];
  notes: string | null;
  merged: Section[];
  /** The mechanisms the research of the run names and their owners, or null when there are none. */
  mechanisms: string | null;
  handoff: string | null;
  branch: PerRepo<string>;
  runtime: RuntimeName;
}

/** The prompt of the first launch, for a fresh chat and for a resumed one. */
export interface VisitPrompt {
  answer: Awaited<ReturnType<typeof readAnswer>>;
  ask: Ask;
  fullFor: (target: string) => string;
  full: string;
  added: string | null;
  continued: Awaited<ReturnType<typeof resumableChat>>;
  basePrompt: string;
  /** The screens the plan touches that the agent may ask to render, or null. */
  renders: RenderOffer | null;
}

/** The first launch of the visit and what its answer needs afterwards. */
export interface FirstLaunch {
  workplace: Awaited<ReturnType<typeof openWorkplace>>;
  exchange: StarterExchange;
  mayQuestion: boolean;
  asked: (value: unknown) => Promise<string[]>;
  value: ImplementationResult;
}

/** The answer of the visit and the checklist its answers corrected so far. */
export interface Followed {
  value: ImplementationResult;
  corrected: string[] | undefined;
}

/** A conflict marker is the first line of the stored body of the conflict; the rest is the stderr of the failed merge. */
export function splitMarker(body: string): { marker: string; storedStderr: string } {
  return {
    marker: body.split('\n')[0]?.trim() ?? '',
    storedStderr: body.split('\n').slice(1).join('\n').trim(),
  };
}
