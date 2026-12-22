// A browser test measures a page only after settledPage has settled it, in the same test callback. The rule reads the
// source order of one file: a call written after settledPage does not count, and a helper outside a test is not checked.
import { bindingName } from './eslint.door-resolve.mjs';

const MESSAGE = 'Call settledPage(page) after the navigation or action, before boundingBox or screenshot.';
const MEASURES = new Set(['boundingBox', 'screenshot']);
const TEST_MODIFIERS = new Set(['only', 'skip', 'fixme', 'fail', 'slow']);

function isTestCallee(callee, context) {
  if (callee.type === 'Identifier') {
    return bindingName(callee, context) === 'test';
  }
  return (
    callee.type === 'MemberExpression' &&
    !callee.computed &&
    callee.object.type === 'Identifier' &&
    bindingName(callee.object, context) === 'test' &&
    callee.property.type === 'Identifier' &&
    TEST_MODIFIERS.has(callee.property.name)
  );
}

// A test callback is the function argument of a call to test or one of its modifiers. test.describe is not one.
function isTestCallback(node, context) {
  const call = node.parent;
  return call.type === 'CallExpression' && call.arguments.includes(node) && isTestCallee(call.callee, context);
}

const measureAfterSettled = {
  meta: {
    type: 'problem',
    schema: [],
    docs: { description: 'Forbid a boundingBox or screenshot call in a browser test before settledPage.' },
  },
  create(context) {
    // The test callbacks around the current node, innermost last. A function that is not a test pushes nothing,
    // so its calls count for the nearest test callback.
    const tests = [];
    const enter = (node) => {
      if (isTestCallback(node, context)) {
        tests.push({ node, settled: false });
      }
    };
    const exit = (node) => {
      if (tests.at(-1)?.node === node) {
        tests.pop();
      }
    };
    return {
      ArrowFunctionExpression: enter,
      'ArrowFunctionExpression:exit': exit,
      FunctionExpression: enter,
      'FunctionExpression:exit': exit,
      CallExpression(node) {
        const current = tests.at(-1);
        const { callee } = node;
        if (!current) {
          return;
        }
        if (callee.type === 'Identifier' && bindingName(callee, context) === 'settledPage') {
          current.settled = true;
          return;
        }
        if (
          !current.settled &&
          callee.type === 'MemberExpression' &&
          !callee.computed &&
          callee.property.type === 'Identifier' &&
          MEASURES.has(callee.property.name)
        ) {
          context.report({ node: callee.property, message: MESSAGE });
        }
      },
    };
  },
};

export const browserSettledPlugin = { rules: { 'measure-after-settled': measureAfterSettled } };
