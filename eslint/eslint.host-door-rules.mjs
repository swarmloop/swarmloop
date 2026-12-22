// The code host door: a run's host calls go through CodeHostRegistry.hostFor(run) or forRun(person), and only the code
// host folder builds a host from an adapter.
import { rule } from './eslint.door-kit.mjs';
import { bindingName, candidates, declaredType, definitionOf, isKnownAs, memberReads } from './eslint.door-resolve.mjs';

function isNamedCall(node, context, name) {
  return (
    node.type === 'CallExpression' && node.callee.type === 'Identifier' && bindingName(node.callee, context) === name
  );
}

function methodOf(node) {
  return node.type === 'CallExpression' && node.callee.type === 'MemberExpression' && !node.callee.computed
    ? node.callee.property.name
    : null;
}

const codeHostRule = rule('Report a host reached by a path other than the door of the run person.', (context) => {
  const { message } = context.options[0];
  const check = (node) => {
    for (const read of memberReads(node)) {
      const onRegistry = isKnownAs(read.receiver, ['CodeHostRegistry'], context, true);
      if (read.member === 'withToken' || (read.member === 'forRun' && onRegistry)) {
        context.report({ node: read.at, message });
      }
    }
  };
  return {
    MemberExpression: check,
    VariableDeclarator: check,
    NewExpression(node) {
      if (node.callee.type === 'Identifier' && bindingName(node.callee, context) === 'RunHosts') {
        context.report({ node, message });
      }
    },
  };
});

const LIST_COPIES = new Set(['filter', 'slice', 'sort', 'toSorted', 'toReversed', 'reverse', 'concat']);
const ELEMENT_CALLS = new Set(['find', 'at', 'findLast', 'pop', 'shift']);
const CALLBACK_CALLS = new Set(['map', 'forEach', 'filter', 'find', 'findLast', 'some', 'every', 'flatMap']);
const LIST_TYPES = new Set(['Array', 'ReadonlyArray']);

function isAdapterList(node, context) {
  return candidates(node, context).some((found) => {
    if (isNamedCall(found, context, 'codeHostAdapters')) {
      return true;
    }
    if (LIST_COPIES.has(methodOf(found))) {
      return isAdapterList(found.callee.object, context);
    }
    if (found.type === 'ArrayExpression') {
      return found.elements.some(
        (element) => element?.type === 'SpreadElement' && isAdapterList(element.argument, context),
      );
    }
    const type = declaredType(found, context);
    return type !== null && LIST_TYPES.has(type.name) && type.args[0]?.name === 'CodeHostAdapter';
  });
}

function patternHolds(pattern, identifier) {
  return (
    pattern.type === 'ArrayPattern' &&
    pattern.elements.some((element) => element === identifier || element?.left === identifier)
  );
}

function isCallbackParameter(definition, context) {
  const callback = definition.node;
  const call = callback.parent;
  const first = callback.params[0];
  if (call?.type !== 'CallExpression' || call.arguments[0] !== callback || !CALLBACK_CALLS.has(methodOf(call))) {
    return false;
  }
  return (first === definition.name || first?.left === definition.name) && isAdapterList(call.callee.object, context);
}

// A name bound to one adapter without a const that holds it: an element of the list, a for-of binding, or the
// parameter of a callback the list calls.
function isBoundAdapter(identifier, context) {
  const definition = definitionOf(identifier, context);
  if (definition?.type === 'Parameter') {
    return isCallbackParameter(definition, context);
  }
  if (definition?.type !== 'Variable') {
    return false;
  }
  const { node: declarator, parent: declaration } = definition;
  if (declarator.init && patternHolds(declarator.id, definition.name)) {
    return isAdapterList(declarator.init, context);
  }
  const loop = declaration.parent;
  return loop.type === 'ForOfStatement' && loop.left === declaration && isAdapterList(loop.right, context);
}

function holdsAdapter(node, context) {
  return candidates(node, context).some((found) => {
    if (isNamedCall(found, context, 'codeHostAdapter')) {
      return true;
    }
    if (ELEMENT_CALLS.has(methodOf(found))) {
      return isAdapterList(found.callee.object, context);
    }
    if (found.type === 'MemberExpression' && found.computed) {
      return isAdapterList(found.object, context);
    }
    return (
      declaredType(found, context)?.name === 'CodeHostAdapter' ||
      (found.type === 'Identifier' && isBoundAdapter(found, context))
    );
  });
}

const adapterCreateRule = rule('Report a host built from an adapter outside the code host folder.', (context) => {
  const { message } = context.options[0];
  return {
    CallExpression(node) {
      if (methodOf(node) === 'create' && holdsAdapter(node.callee.object, context)) {
        context.report({ node: node.callee.property, message });
      }
    },
  };
});

export const hostDoorRules = { 'code-host': codeHostRule, 'adapter-create': adapterCreateRule };
