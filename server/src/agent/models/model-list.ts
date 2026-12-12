import type { SandboxMount } from '../../core/files/sandbox-mount';
import type { AgentRuntime } from '../../integrations/agent-runtime/agent-runtime';
import { modelApiHosts, sandboxUserId } from '../../sandbox/launch/launch';
import type { SandboxService } from '../../sandbox/sandbox.service';

/** Runs the model list of a runtime in its own image through the sandbox, and returns what it prints. */
export function sandboxModelLister(
  sandbox: SandboxService,
  runtime: AgentRuntime,
  credential: { name: string; value: string },
  mount: SandboxMount,
): () => Promise<string> {
  return async () => {
    const child = await sandbox.spawn({
      runtime: runtime.name,
      runKey: 'model-list',
      step: `model-list-${runtime.name}`,
      attemptId: '',
      mounts: [mount],
      allowHosts: modelApiHosts(runtime.name),
      env: [credential],
      command: [runtime.command, ...(runtime.modelListArgs() ?? [])],
      userId: sandboxUserId(),
    });
    const chunks: Buffer[] = [];
    child.stdout?.on('data', (chunk: Buffer) => chunks.push(chunk));
    const code = await new Promise<number | null>((resolve, reject) => {
      child.once('error', reject);
      child.once('close', resolve);
    });
    if (code !== 0) {
      throw new Error(`model list exited with ${code}`);
    }
    return Buffer.concat(chunks).toString('utf8');
  };
}
