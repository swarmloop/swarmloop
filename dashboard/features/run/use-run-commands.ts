'use client';

import type { Dispatch, MutableRefObject, SetStateAction } from 'react';
import { useState } from 'react';
import {
  rebaseRun as rebaseEndpoint,
  replayStep,
  resumeRun as resumeEndpoint,
  skipTask as skipEndpoint,
  stopRun as stopEndpoint,
} from '../../lib/endpoints/endpoints';
import { openElapsed } from '../../lib/format/elapsed';
import { REASON } from '@contract/states/run-state';
import { stoppedWords } from '@contract/states/state-words';
import { isTaken, type CommandTaken } from '@contract/commands/command';
import { inState } from '../../lib/run-actions';
import { useTakenCommands } from '../shell';
import type { FlowMemory } from './status/flow-state';
import type { PhaseName } from '@contract/steps/steps';
import type { FlowView, ReplayBody } from '@contract/api';

/** What the commands read and write of the run screen's state. */
interface CommandContext {
  flow: FlowView | null;
  setFlow: Dispatch<SetStateAction<FlowView | null>>;
  setError: Dispatch<SetStateAction<string | null>>;
  setNow: Dispatch<SetStateAction<number>>;
  setReplay: Dispatch<SetStateAction<string | null>>;
  setPending: Dispatch<SetStateAction<{ prompt: string; phases: PhaseName[] } | null>>;
  memory: MutableRefObject<FlowMemory>;
  /** Takes the address a command is given on and returns the move to the run's path for its answer. */
  followFromHere: () => () => void;
}

/** A line the run page shows, tagged with the key of the run whose command it is about. */
interface RunLine {
  key: string;
  text: string;
}

/**
 * The commands of a run (stop, rebase, replay, resume, skip). A command the server answers as taken resolves its caller at
 * once: the page shows that it is at work, and follows the run when it ends well or shows its error when it does not.
 */
export function useRunCommands({
  flow,
  setFlow,
  setError,
  setNow,
  setReplay,
  setPending,
  memory,
  followFromHere,
}: CommandContext): {
  stopRun: () => Promise<void>;
  rebaseRun: () => Promise<void>;
  startReplay: (step: string, prompt: string, phases: PhaseName[], attachments?: string[]) => Promise<void>;
  resumeRun: () => void;
  skipTask: (taskId: string) => Promise<void>;
  /** The notice of a taken command still at work, for the run on the page; null otherwise. */
  notice: string | null;
  /** The error of a taken command that ended with one, for the run on the page; null otherwise. */
  commandError: string | null;
} {
  const [notice, setNotice] = useState<RunLine | null>(null);
  const [commandError, setCommandError] = useState<RunLine | null>(null);
  const { ended } = useTakenCommands();

  /**
   * Shows that the command was taken, and watches its end: a failure is shown, and a success runs `afterEnd` when the
   * command moves the run (Resume, Rebase, Replay).
   */
  const watchTaken = (key: string, label: string, taken: CommandTaken, afterEnd?: () => void): void => {
    const line: RunLine = { key, text: `${label} was taken and is still at work; this page shows its end.` };
    setNotice(line);
    ended(taken).then(
      () => {
        setNotice((current) => (current === line ? null : current));
        afterEnd?.();
      },
      (cause: Error) => {
        setNotice((current) => (current === line ? null : current));
        setCommandError({ key, text: `${label} failed: ${cause.message}` });
      },
    );
  };

  const stopRun = (): Promise<void> => {
    if (!flow) {
      return Promise.resolve();
    }
    const key = flow.key;
    setCommandError(null);
    return stopEndpoint(key).then((answer) => {
      if (isTaken(answer)) {
        watchTaken(key, 'Stop', answer);
        return;
      }
      setFlow((current) => {
        if (!current) {
          return current;
        }
        memory.current = {
          ...memory.current,
          heldMs: current.stepStartedAt ? openElapsed(current.stepStartedAt, Date.now()) : 0,
          heldStart: current.stepStartedAt,
        };
        return {
          ...inState(current, 'stopped', { code: REASON.stopped, message: stoppedWords() }),
          status: 'failed',
          resume: 'ready',
        };
      });
      setNow(Date.now());
    });
  };

  const rebaseRun = (): Promise<void> => {
    if (!flow) {
      return Promise.resolve();
    }
    const key = flow.key;
    setCommandError(null);
    const moveOn = followFromHere();
    return rebaseEndpoint(key).then((answer) => {
      if (isTaken(answer)) {
        watchTaken(key, 'Rebase', answer, moveOn);
        return;
      }
      moveOn();
      setFlow((current) =>
        current
          ? {
              ...inState(current, 'working'),
              status: 'running',
              resume: 'running',
              stepStartedAt: null,
              currentStep: current.status === 'done' ? 'code-review' : current.currentStep,
            }
          : current,
      );
    });
  };

  const startReplay = (step: string, prompt: string, phases: PhaseName[], attachments?: string[]): Promise<void> => {
    if (!flow) {
      return Promise.resolve();
    }
    const run = flow;
    setCommandError(null);
    const moveOn = followFromHere();
    return replayStep(run.key, step, {
      prompt,
      phases,
      ...(attachments ? { attachments } : {}),
    } satisfies ReplayBody).then((answer) => {
      if (isTaken(answer)) {
        watchTaken(run.key, 'Replay', answer, moveOn);
      } else {
        moveOn();
        memory.current = { ...memory.current, pinnedAt: run.updatedAt };
        setFlow((current) =>
          current
            ? {
                ...inState(current, 'working'),
                status: 'running',
                currentStep: step,
                resume: 'running',
                stepStartedAt: null,
              }
            : current,
        );
      }
      setReplay(null);
      setPending(null);
    });
  };

  const resumeRun = (): void => {
    if (!flow) {
      return;
    }
    const run = flow;
    setCommandError(null);
    const moveOn = followFromHere();
    resumeEndpoint(run.key)
      .then((answer) => {
        if (isTaken(answer)) {
          watchTaken(run.key, 'Resume', answer, moveOn);
          return;
        }
        moveOn();
        memory.current = { ...memory.current, pinnedAt: run.updatedAt };
        setFlow((current) =>
          current
            ? { ...inState(current, 'working'), status: 'running', resume: 'running', stepStartedAt: null }
            : current,
        );
      })
      .catch((cause: unknown) => setError(cause instanceof Error ? cause.message : 'resume failed'));
  };

  const skipTask = (taskId: string): Promise<void> => {
    if (!flow) {
      return Promise.resolve();
    }
    const key = flow.key;
    setCommandError(null);
    return skipEndpoint(key, taskId).then((answer) => {
      if (isTaken(answer)) {
        watchTaken(key, 'Skip', answer);
      }
    });
  };

  return {
    stopRun,
    rebaseRun,
    startReplay,
    resumeRun,
    skipTask,
    notice: notice && notice.key === flow?.key ? notice.text : null,
    commandError: commandError && commandError.key === flow?.key ? commandError.text : null,
  };
}
