import type { Logger } from '@nestjs/common';
import type { AppConfig } from '../../config/env/env';
import { credentialFor, missingCredential } from '../../config/agents/agents';
import type { PersonalCredentials } from '../../auth/tokens/personal-credentials.service';
import type { RunRepository } from '../../history/runs/run.repository';
import type { UserSettingRepository } from '../../history/accounts/user-setting.repository';
import { starterOf } from '../../history/runs/run-starter';
import { StepStopped } from '../run/step-stopped';
import type { LiveHub } from '../../live/live.hub';
import type { Clock } from '../../core/clock';
import { AwakeTime, SAMPLE_MS } from '../../core/runtime/awake-time';
import { backgroundWork } from '../../core/runtime/background-work';
import type { AgentRuntime, AgentTools } from '../../integrations/agent-runtime/agent-runtime';
import type { RuntimeName } from '../../integrations/agent-runtime/agent-runtime.registry';
import { modelApiHosts } from '../../sandbox/launch/launch';
import type { SandboxService } from '../../sandbox/sandbox.service';
import type { AgentRunInput as BaseAgentRunInput } from '../run/input';
import { endedBySignal, type AgentRunResult } from '../run/result';
import type { KillReason } from '../limits/limits';
import type { RunStop } from '../run/stop';
import type { StoredModels } from '../models/stored-models';
import { LaunchScope } from './scope';
import { readOnlyTree } from './args';
import type { AgentLaunchEnv } from './env';
import type { AgentLaunchPrep } from './prep';
import { AgentProcess } from './process';
import { SessionWrites } from '../run/session-writes';
import { AttemptMeter } from '../run/attempt';
import { NO_USAGE } from '../stream/since-recorded';
import { OutputTail } from '../stream/output-tail';
import { PaidUseWatch } from '../limits/paid-use-watch';
import { LimitGuard } from '../limits/limit-guard';
import { SERVER_PAUSE_NOTE } from '../../contract/states/server-pause';
import { AttemptLog } from '../stream/live-output';
import { StartHold } from '../limits/start-hold';
import { containerSampler } from '../../sandbox/containers/container-sampler';

type LaunchInput = BaseAgentRunInput & { tools: AgentTools };

/** How the process ended: the exit code the result reports and the line the log ends with. */
function exitOutcome(
  finishedByResult: boolean,
  killReason: KillReason | null,
  exitCode: AgentRunResult['exitCode'],
): { code: AgentRunResult['exitCode']; ending: string } {
  const code = finishedByResult ? 0 : killReason ? 1 : exitCode;
  const ending =
    finishedByResult || !killReason
      ? `process exited ${finishedByResult ? 0 : exitCode}`
      : `process killed: ${String(killReason)}`;
  return { code, ending };
}

/** One agent launch: spawn the process, stream it, guard its limits, log it, keep its session and return its result. */
export class AgentLaunch {
  constructor(
    private readonly config: AppConfig,
    private readonly clock: Clock,
    private readonly sandbox: SandboxService,
    private readonly runStop: RunStop,
    private readonly logger: Logger,
    private readonly launchPrep: AgentLaunchPrep,
    private readonly launchEnv: AgentLaunchEnv,
    private readonly stored: StoredModels,
    private readonly live?: LiveHub,
    private readonly credentials?: PersonalCredentials,
    private readonly runs?: RunRepository,
    private readonly settings?: UserSettingRepository,
  ) {}

  /**
   * The credential this launch runs with: the given login's own, else the run's starter's own, else the server's env. With none the run stops, as a
   * Stop does, and says which runtime is missing: the person may have disconnected after the run was created.
   */
  async credentialOf(
    key: string,
    runtime: RuntimeName,
    login?: string | null,
  ): Promise<{ name: string; value: string; owner: string | null }> {
    if (!this.credentials || (login === undefined && !this.runs)) {
      return { ...credentialFor(this.config.env, runtime), owner: null };
    }
    const starter = login === undefined ? await this.starterOfRun(key) : login;
    const found = await this.credentials.runtimeCredential(runtime, starter);
    if (!found) {
      this.runStop.halt(key);
      throw new StepStopped([], missingCredential(runtime), null);
    }
    return found;
  }

  private async starterOfRun(key: string): Promise<string | null> {
    const run = await (this.runs as RunRepository).findRun(key);
    return run ? starterOf(this.runs as RunRepository, run) : null;
  }

  /** One launch of the process: spawn it, read its stream until it exits, and return what it did. */
  async once(input: LaunchInput, runtime: AgentRuntime, resumed: boolean): Promise<AgentRunResult> {
    const env = this.config.env;
    const credential = await this.credentialOf(input.runKey, runtime.name, input.login);
    const paidUse = await PaidUseWatch.open(runtime, this.settings, credential.owner);
    const launch = this.launchPrep.prepare(input, runtime, resumed);
    const tmp = await this.launchPrep.runTmp(input);
    const prices = await this.stored.prices(runtime.name);
    let started = this.clock.now();
    let awake = new AwakeTime(this.clock, SAMPLE_MS);
    const hold = new StartHold(input.onStartWait);
    const scope = new LaunchScope(input, this.live);
    const { live } = scope;
    const workMounts = readOnlyTree(runtime, input.mode)
      ? input.mounts.map((mount) => ({ ...mount, readonly: true }))
      : input.mounts;
    const step = input.liveStep ?? input.step;
    const onPaused = (): void => {
      hold.waits();
      live?.changed({ kind: 'agent', key: input.runKey, step });
      live?.log({ key: input.runKey, step, body: `${SERVER_PAUSE_NOTE}\n` });
    };
    const onWait = (text: string): void => {
      hold.waits();
      live?.changed({ kind: 'agent', key: input.runKey, step });
      live?.log({ key: input.runKey, step, body: `${text}\n` });
    };
    const process = await AgentProcess.spawn(
      this.sandbox,
      {
        runtime: runtime.name,
        runKey: input.runKey,
        step: input.step,
        attemptId: input.attemptId,
        mounts: [...workMounts, ...launch.mounts],
        statePath: launch.statePath,
        allowHosts: [...new Set([...(input.allowHosts ?? []), ...modelApiHosts(runtime.name)])],
        manifestHosts: input.manifestHosts,
        env: [await this.launchEnv.credential(runtime, credential, env)],
        command: [runtime.command, ...launch.args],
        unsetEnv: launch.unsetEnv,
        userId: launch.userId,
        ...(input.project ? { project: input.project } : {}),
        ...tmp,
      },
      scope.held(onPaused, { step, onWait, withoutPlace: input.withoutPlace }),
    ).finally(() => hold.spawned());
    if (hold.wasHeld) {
      // The wait for the pause to end or for an agent place is neither the visit's time nor a host suspension.
      started = this.clock.now();
      awake = new AwakeTime(this.clock, SAMPLE_MS);
      live?.changed({ kind: 'agent', key: input.runKey, step });
    }
    const meter = new AttemptMeter(
      {
        model: input.model,
        prices,
        prior: input.prior ?? NO_USAGE,
        finalUsage: (line) => runtime.finalUsage(line),
        readStreamLine: (line) => runtime.readStreamLine(line),
        idPrefix: `launch-${input.agentCalls}:`,
      },
      input.onRequest,
      input.onFinal,
    );
    const log = new AttemptLog(input.runKey, step, () => meter.billed(), live);
    const writes = backgroundWork.owner('SessionWrites');
    const sessionWrites = new SessionWrites(scope.sessionFile, writes);
    try {
      await scope.countLaunch(step);
      log.begin();
      const sessionUsd = (): number => (input.chatSpentUsd ?? 0) + meter.billed().usd;

      let chatId = input.resumeChatId;
      let killReason: KillReason | null = null;
      let finishedByResult = false;
      let buffer = '';
      const tail = new OutputTail();
      const killedBy = (): KillReason | null => killReason;
      const stop = (reason: KillReason): void => {
        killReason = reason;
        sessionWrites.queue({
          chatId,
          resumed,
          completed: false,
          killReason,
          usd: sessionUsd(),
          model: input.model,
          resultName: input.resultName,
        });
        process.kill();
      };
      const guard = new LimitGuard(
        this.logger,
        {
          model: input.model,
          timeLimitMs: input.timeLimitMs ?? env.REQUIREMENTS_TIMEOUT_MS,
          idleLimitMs: env.IDLE_TIMEOUT_MS,
          spentUsd: input.spentUsd,
          maxRunUsd: env.MAX_RUN_USD,
          stepUsdMax: env.STEP_USD_MAX,
          stepTokenMax: env.STEP_TOKEN_MAX,
          auto: input.auto === true,
        },
        {
          awake,
          billed: () => meter.billed(),
          finished: () => finishedByResult,
          killReason: killedBy,
          kill: stop,
        },
      );

      const onData = (chunk: Buffer): void => {
        awake.touch();
        log.note(chunk.toString('utf8'));
        input.onOutput?.(chunk.toString('utf8'));
        buffer += chunk.toString('utf8');
        const lines = buffer.split('\n');
        buffer = lines.pop() ?? '';
        for (const line of lines) {
          tail.stdout(line);
          paidUse.note(line);
          const piece = meter.ingest(line);
          if (!piece) {
            continue;
          }
          if (piece.chatId) {
            chatId = piece.chatId;
            sessionWrites.chatNamed({
              chatId,
              resumed,
              completed: false,
              killReason: null,
              usd: sessionUsd(),
              model: input.model,
              resultName: input.resultName,
            });
          }
          meter.count(piece);
          if (piece.stops && !finishedByResult) {
            finishedByResult = true;
            process.kill(false);
          }
        }
        if (killReason === null && !finishedByResult && paidUse.hit()) {
          stop('paid use');
        }
        if (killReason === null && !finishedByResult && input.loop?.pending()) {
          stop('loop');
        }
        guard.check();
      };
      const onErr = (chunk: Buffer): void => {
        awake.touch();
        log.note(chunk.toString('utf8'));
        tail.error(chunk.toString('utf8'));
      };
      const takeSample = containerSampler(this.sandbox, this.clock, process.containerName, 'agent', (sample) => {
        log.addSample(sample);
        log.publish();
      });
      const exitCode = await process.wait(
        {
          data: onData,
          error: onErr,
          processError: (error) => log.note(`${error.code ?? 'error'}: ${error.message}\n`),
          sample: takeSample,
          tick: () => guard.check(),
        },
        () => killReason !== null || finishedByResult,
        {
          time: awake,
          idleLimitMs: env.IDLE_TIMEOUT_MS,
          wallLimitMs: input.timeLimitMs ?? env.REQUIREMENTS_TIMEOUT_MS,
          timeout: () => guard.check(),
        },
      );
      log.close();
      input.onLaunchEnd?.();
      const finished = this.clock.now();
      const priced = meter.billed();
      const finalKillReason = finishedByResult ? null : killedBy();
      await sessionWrites.write({
        chatId,
        resumed,
        completed: finishedByResult || (killReason === null && exitCode === 0),
        killReason: finalKillReason,
        usd: sessionUsd(),
        model: input.model,
        resultName: input.resultName,
      });
      meter.flush(buffer);
      const end = tail.ending(runtime, buffer, this.clock.now(), paidUse.endedOn(finalKillReason));
      const exit = exitOutcome(finishedByResult, killReason, exitCode);
      const output = log.finish(exit.ending);
      // The end line goes through the parser too, so it is stored as a status block. A newline first closes a line the stream left open.
      input.onOutput?.(`\n${exit.ending}\n`);
      return {
        responseText: meter.answer(),
        chatId,
        tokensIn: priced.tokensIn,
        tokensOut: priced.tokensOut,
        usd: priced.usd,
        reported: meter.reported(),
        killReason: finalKillReason,
        exitCode: exit.code,
        ...endedBySignal(exitCode, finishedByResult || killReason !== null, this.runStop.halted(input.runKey), process),
        output,
        shellEdits: runtime.countShellEdits(output),
        resumed,
        decided: meter.decided(input.answered),
        backgroundKilled: meter.backgroundKilled(input.answered),
        orphanOnly: meter.orphanOnly(),
        ...end,
        calls: 1,
        samples: log.samples,
        durationMs: finished - started,
        startedAt: new Date(started).toISOString(),
        finishedAt: new Date(finished).toISOString(),
      };
    } finally {
      await process.end();
      log.close();
      await writes.settled();
    }
  }
}
