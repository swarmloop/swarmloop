// A stored value is worked out and written only when something happened. A repeating timer only looks at what sends
// no event, so product code does not start one; a file in the allowlist below needs one and says why.
const BANNED = new Set(['setInterval', 'markedInterval']);
const MESSAGE =
  'Do not start a repeating timer: a stored value is worked out and written only when something happened, and a repeating timer only looks at what sends no event (a code host, a container, the disk, the end of a limit). Such a file goes in REPEATING_TIMER_ALLOWLIST with its reason.';

const noRepeatingTimer = {
  meta: {
    type: 'problem',
    schema: [],
    docs: { description: 'Forbid repeating timers in server code outside the allowlist.' },
  },
  create(context) {
    return {
      CallExpression(node) {
        const callee = node.callee;
        if (callee.type === 'Identifier' && BANNED.has(callee.name)) {
          context.report({ node: callee, message: MESSAGE });
        }
        if (
          callee.type === 'MemberExpression' &&
          !callee.computed &&
          callee.property.type === 'Identifier' &&
          BANNED.has(callee.property.name)
        ) {
          context.report({ node: callee.property, message: MESSAGE });
        }
      },
    };
  },
};

export const repeatingTimerPlugin = { rules: { 'no-repeating-timer': noRepeatingTimer } };

// The product files that start a repeating timer, each with the reason it looks at what sends no event.
export const REPEATING_TIMER_ALLOWLIST = {
  'server/src/pipeline/reconciler/reconciler.ts': 'the reconciler pass looks at what sends no event',
  'server/src/pipeline/backlog/scheduling/scheduler.ts': 'the backlog scheduler pass looks at what sends no event',
  'server/src/pipeline/housekeeping/housekeeping.ts':
    'the merge watch and the freeing of folders look at what sends no event',
  'server/src/readiness/rebuild-timer.ts': 'rebuilds readiness while a page is open',
  'server/src/pipeline/housekeeping/server-stall-watch.ts': 'measures the main loop',
  'server/src/pipeline/housekeeping/tick-worker.ts': 'measures the main loop',
  'server/src/agent/launch/process.ts': 'takes the agent samples',
  'server/src/environment/project/run-shell.ts': 'takes the check samples',
  'server/src/environment/services/with-services.ts': 'takes the service container samples',
  'server/src/environment/checks/browser/renderer-samples.ts': 'takes the renderer container samples',
  'server/src/core/output/entered-marks.ts': 'defines markedInterval',
};
