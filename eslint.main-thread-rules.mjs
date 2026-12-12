// Directory work and child processes on the server's main thread block every request while they run. Product code
// uses the async form (fs/promises, execFile, spawn); a file in the allowlist below still needs a sync directory call
// and says why. The sync child process calls have no allowlist.
const BANNED = new Set(['readdirSync', 'rmSync', 'cpSync', 'opendirSync']);
const FS_MODULES = new Set(['fs', 'node:fs']);
const MESSAGE =
  'Do not do directory work on the main thread: use the async form from fs/promises (readdir, rm, cp, opendir).';

const noSyncDirectoryWork = {
  meta: { type: 'problem', schema: [], docs: { description: 'Forbid sync directory calls in server code.' } },
  create(context) {
    return {
      ImportDeclaration(node) {
        if (!FS_MODULES.has(node.source.value)) {
          return;
        }
        for (const specifier of node.specifiers) {
          if (specifier.type === 'ImportSpecifier' && BANNED.has(specifier.imported.name)) {
            context.report({ node: specifier, message: MESSAGE });
          }
        }
      },
      MemberExpression(node) {
        if (!node.computed && node.property.type === 'Identifier' && BANNED.has(node.property.name)) {
          context.report({ node: node.property, message: MESSAGE });
        }
      },
    };
  },
};

const BANNED_PROCESS = new Set(['execFileSync', 'execSync', 'spawnSync']);
const PROCESS_MODULES = new Set(['child_process', 'node:child_process']);
const PROCESS_MESSAGE =
  'Do not start a process synchronously on the main thread: use the async form from child_process (execFile, spawn).';

const noSyncChildProcess = {
  meta: { type: 'problem', schema: [], docs: { description: 'Forbid sync child process calls in server code.' } },
  create(context) {
    return {
      ImportDeclaration(node) {
        if (!PROCESS_MODULES.has(node.source.value)) {
          return;
        }
        for (const specifier of node.specifiers) {
          if (specifier.type === 'ImportSpecifier' && BANNED_PROCESS.has(specifier.imported.name)) {
            context.report({ node: specifier, message: PROCESS_MESSAGE });
          }
        }
      },
      MemberExpression(node) {
        if (!node.computed && node.property.type === 'Identifier' && BANNED_PROCESS.has(node.property.name)) {
          context.report({ node: node.property, message: PROCESS_MESSAGE });
        }
      },
    };
  },
};

export const mainThreadPlugin = {
  rules: { 'no-sync-directory-work': noSyncDirectoryWork, 'no-sync-child-process': noSyncChildProcess },
};

// The product files that still do sync directory work, each with the reason it has not moved to the async form.
export const SYNC_DIRECTORY_ALLOWLIST = {
  'server/src/agent/launch/args.ts': 'builds the argument list of one launch in a sync function',
  'server/src/agent/launch/chat-mode.ts': 'reads the skill folders while it builds a prompt in a sync function',
  'server/src/agent/launch/skill-briefs.ts': 'reads the skill folders while it builds a prompt in a sync function',
  'server/src/config/agents/checkout-path.ts': 'resolves a checkout path at start-up',
  'server/src/core/output/attempt-output.ts':
    'one listing for a run from before attempts, which has no attempt rows to look up',
  'server/src/environment/image/project-image.ts': 'looks for the project image files at start-up',
  'server/src/git/rebase/hidden-worktree.ts': 'works in a throwaway worktree during a rebase',
  'server/src/git/rebase/rebase.ts': 'works in a throwaway worktree during a rebase',
  'server/src/git/repo-names.ts': 'reads the repository folder names at start-up',
  'server/src/git/worktree-tree.ts': 'copies and lists a worktree in a sync function',
  'server/src/history/files/attachment-store.ts': 'removes a small attachment folder in a sync function',
  'server/src/history/database/migration-guard.ts': 'lists the migration folder at start-up',
  'server/src/history/files/run-paths.ts': 'removes a run folder in a sync function',
  'server/src/history/files/stored-files.ts': 'lists the stored files of one run in a sync function',
  'server/src/integrations/code-host/adapters.ts': 'lists the adapters at start-up',
  'server/src/pipeline/backlog/planner/turns/turn-brief-files.ts':
    'replaces the small task brief folder of a turn in a sync function',
  'server/src/pipeline/backlog/planner/turns/turn-workspace.ts': 'prepares a small turn folder in a sync function',
  'server/src/pipeline/lifecycle/workspace-guard.ts': 'checks a workspace folder in a sync function',
  'server/src/sandbox/containers/egress.ts': 'writes the proxy files at container start in a sync function',
  'server/src/sandbox/containers/leases/lease-files.ts': 'lists and removes the proxy policy files in a sync function',
  'server/src/sandbox/containers/leases/render-leases.ts': 'writes and removes the port lease files in a sync function',
  'server/src/sandbox/mounts/project-git.ts': 'copies the small git metadata of a container start in a sync function',
  'server/src/sandbox/launch/launch.ts': 'prepares the state folder of one launch in a sync function',
  'server/src/steps/prepare/prepare.step.ts': 'lists the project files while preparing in a sync function',
  'server/src/steps/research/research.step.ts': 'lists the project files while researching in a sync function',
  'server/src/steps/shared/git-work/checkout.service.ts': 'removes and lists a checkout in a sync function',
  'server/src/steps/shared/prompts/skill-prompt.ts':
    'reads the skill folders while it builds a prompt in a sync function',
};
