import { mkdirSync } from 'fs';
import { join } from 'path';
import { Injectable } from '@nestjs/common';
import { AppConfig } from '../../config/env/env';
import { resolveRepoRoot } from '../../config/env/repo-root';
import { Clock } from '../../core/clock';
import { RuntimeModelsRepository } from '../../history/catalogs/runtime-models.repository';
import { refreshDue } from '../../history/catalogs/refresh-due';
import { RUNTIME_NAMES, runtimeFor, type RuntimeName } from '../../integrations/agent-runtime/agent-runtime.registry';
import { SandboxService } from '../../sandbox/sandbox.service';
import { sandboxModelLister } from './model-list';
import { envCredential } from './runtime-model-lists';
import { fetchContextTable } from './context-windows';
import { fetchPriceTable } from './prices';

/** The one place prices, context windows and model lists are fetched: each runtime whose last try is a day old is read and stored. */
@Injectable()
export class RuntimeModelRefresh {
  constructor(
    private readonly config: AppConfig,
    private readonly clock: Clock,
    private readonly sandbox: SandboxService,
    private readonly rows: RuntimeModelsRepository,
  ) {}

  /**
   * Refreshes every runtime whose row is missing or whose last try, clean or failed, is a day old or more. A runtime
   * whose list the start needs and can read, and that has none stored, is read again at every start, so a failed first
   * read never keeps the server from starting for a day.
   */
  async refreshDue(): Promise<void> {
    const stored = new Map((await this.rows.findMany(RUNTIME_NAMES)).map((row) => [row.runtime, row]));
    for (const name of RUNTIME_NAMES) {
      const row = stored.get(name);
      const listMissing = (row?.modelList ?? '').trim() === '' && this.readsList(name);
      if (listMissing || refreshDue(row?.triedAt ?? null, this.clock.now())) {
        await this.refresh(name);
      }
    }
  }

  /** Stores the pieces it read and the first failure; a piece that failed keeps its old value. */
  private async refresh(name: RuntimeName): Promise<void> {
    const failures: string[] = [];
    const found: { prices?: string; contexts?: string; modelList?: string } = {};
    try {
      found.prices = JSON.stringify(await fetchPriceTable(name));
    } catch (error) {
      failures.push(messageOf(error));
    }
    try {
      const contexts = await fetchContextTable(name);
      if (contexts !== null) {
        found.contexts = JSON.stringify(contexts);
      }
    } catch (error) {
      failures.push(messageOf(error));
    }
    const lister = this.listerFor(name);
    if (lister) {
      try {
        const output = await lister();
        if (output.trim() === '') {
          failures.push(`the model list of ${name} is empty`);
        } else {
          found.modelList = output;
        }
      } catch (error) {
        failures.push(messageOf(error));
      }
    }
    await this.rows.saveTry(name, { ...found, failure: failures[0] ?? null }, this.clock.iso());
    if (found.modelList !== undefined) {
      runtimeFor(name).useModelList(found.modelList);
    }
  }

  /** True for a runtime that has a model list and whose credential the env holds. */
  private readsList(name: RuntimeName): boolean {
    return runtimeFor(name).modelListArgs() !== null && envCredential(this.config.env, name) !== null;
  }

  /** A runtime with no model list, or no credential in the env, reads none. */
  private listerFor(name: RuntimeName): (() => Promise<string>) | null {
    const runtime = runtimeFor(name);
    const credential = envCredential(this.config.env, name);
    if (runtime.modelListArgs() === null || credential === null) {
      return null;
    }
    const root = resolveRepoRoot(this.config.env.SWARMLOOP_ROOT, __dirname);
    const mount = { hostPath: join(root, 'worktrees'), containerPath: '/work' };
    mkdirSync(mount.hostPath, { recursive: true });
    return sandboxModelLister(this.sandbox, runtime, credential, mount);
  }
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
