// The state door (ARCHITECTURE.md rule 3): a run's state changes only through server/src/history/run-state.ts. These
// rules read a write by its structure: the columns it sets, followed to where they were built, and the table it
// writes to, followed to where the table came from.
import { propertyKey, rule } from './eslint.door-kit.mjs';
import { bindingName, candidates, declaredType, isNamed, returnedValues } from './eslint.door-resolve.mjs';

const STATE_COLUMNS = new Set(['state', 'stateReason']);
const TABLE_WRITES = new Set(['update', 'insert', 'save', 'upsert', 'create']);
// How far the columns are followed through functions written in the same file.
const MAX_DEPTH = 8;

// The columns a write sets: the keys of the object literal they were built in, with spreads followed, and whether
// some part has an origin that is not visible here. A call of a function written in this file is read through what it
// returns; any other call is trusted as built by its callee. A value is no column.
function columnsOf(node, context, depth = 0) {
  const columns = { keys: new Set(), unknown: false };
  const merge = (other) => {
    other.keys.forEach((key) => columns.keys.add(key));
    columns.unknown ||= other.unknown;
  };
  for (const found of candidates(node, context)) {
    if (found.type === 'ObjectExpression') {
      for (const property of found.properties) {
        const key = property.type === 'Property' ? propertyKey(property) : null;
        if (property.type === 'SpreadElement') {
          merge(columnsOf(property.argument, context, depth));
        } else if (key === null) {
          columns.unknown = true;
        } else {
          columns.keys.add(key);
        }
      }
    } else if (found.type === 'ArrayExpression') {
      found.elements.filter(Boolean).forEach((element) => merge(columnsOf(element, context, depth)));
    } else if (found.type === 'CallExpression') {
      const returned = depth < MAX_DEPTH ? returnedValues(found, context) : null;
      (returned ?? []).forEach((value) => merge(columnsOf(value, context, depth + 1)));
    } else if (!isNothing(found)) {
      columns.unknown = true;
    }
  }
  return columns;
}

function isNothing(node) {
  return (node.type === 'Literal' && node.value === null) || (node.type === 'Identifier' && node.name === 'undefined');
}

function holdsState(columns) {
  return [...columns.keys].some((key) => STATE_COLUMNS.has(key));
}

// The text of a string literal or a template, with its parts joined by a NUL, so no match runs across a `${}` part.
export function stringText(node) {
  if (node.type === 'TemplateLiteral') {
    return node.quasis.map((part) => part.value.cooked).join('\u0000');
  }
  return typeof node.value === 'string' ? node.value : null;
}

function insideColumnDecorator(node) {
  for (let current = node.parent; current; current = current.parent) {
    if (current.type === 'Decorator') {
      const call = current.expression;
      return call.type === 'CallExpression' && call.callee.type === 'Identifier' && call.callee.name === 'Column';
    }
  }
  return false;
}

function isOneArgumentSet(node) {
  const { callee } = node;
  return (
    callee.type === 'MemberExpression' &&
    !callee.computed &&
    callee.property.name === 'set' &&
    node.arguments.length === 1
  );
}

const stateWriteRule = rule('Report a write of the state columns of a run outside run-state.ts.', (context) => {
  const { message } = context.options[0];
  const checkText = (node) => {
    const text = stringText(node);
    if (text !== null && /\bstate_reason\b/.test(text) && !insideColumnDecorator(node)) {
      context.report({ node, message });
    }
  };
  const checkTarget = (node) => {
    const target = node.left.type === 'MemberExpression' ? node.left.property : node.left;
    if (target.type === 'Identifier' && target.name === 'stateReason') {
      context.report({ node, message });
    }
  };
  return {
    Literal: checkText,
    TemplateLiteral: checkText,
    AssignmentExpression: checkTarget,
    CallExpression(node) {
      if (isOneArgumentSet(node) && holdsState(columnsOf(node.arguments[0], context))) {
        context.report({ node, message });
      }
    },
  };
});

const STATE_SQL = /\bSET\s+state\b|\bstate\s*=\s*[?'"]/;

function isRunEntity(node, context) {
  return isNamed(node, 'RunEntity', context);
}

// Whether a node is the repository of an entity: a `getRepository(Entity)` call, or a value typed as its repository.
export function isRepositoryOf(node, entity, context) {
  return candidates(node, context).some((found) => {
    const callee = found.type === 'CallExpression' ? found.callee : null;
    if (callee?.type === 'MemberExpression' && callee.property.name === 'getRepository') {
      return isNamed(found.arguments[0], entity, context);
    }
    const type = declaredType(found, context);
    return type?.name === 'Repository' && type.args[0]?.name === entity;
  });
}

function isRunTable(node, context) {
  return isRepositoryOf(node, 'RunEntity', context);
}

// A query builder that inserts into the run table: `.into(RunEntity)` in its chain, or a chain of the run table itself.
function isRunRowBuilder(chain, context) {
  let current = chain;
  while (current.type === 'CallExpression' && current.callee.type === 'MemberExpression') {
    if (current.callee.property.name === 'into' && isRunEntity(current.arguments[0], context)) {
      return true;
    }
    current = current.callee.object;
  }
  return isRunTable(current, context);
}

// Where the columns of a call sit, when the call writes the run table: [columns, whether an unknown part is refused].
function runTableWrite(node, context) {
  const { callee, arguments: args } = node;
  if (
    callee.type === 'Identifier' &&
    bindingName(callee, context) === 'conditionalUpdate' &&
    isRunTable(args[0], context)
  ) {
    return [
      [args[2], true],
      [args[4], true],
    ];
  }
  if (callee.type === 'MemberExpression' && !callee.computed && callee.property.name === 'values') {
    return isRunRowBuilder(callee.object, context) ? [[args[0], false]] : [];
  }
  if (callee.type !== 'MemberExpression' || callee.computed || !TABLE_WRITES.has(callee.property.name)) {
    return [];
  }
  const viaManager = isRunEntity(args[0], context);
  if (!viaManager && !isRunTable(callee.object, context)) {
    return [];
  }
  const name = callee.property.name;
  const refused = name === 'update' || name === 'upsert';
  return [[args[(name === 'update' ? 1 : 0) + (viaManager ? 1 : 0)], refused]];
}

function isAssignOnRun(node, context) {
  const { callee } = node;
  const isAssign =
    callee.type === 'MemberExpression' && callee.object.name === 'Object' && callee.property.name === 'assign';
  return isAssign && node.arguments[0] !== undefined && declaredType(node.arguments[0], context)?.name === 'RunEntity';
}

const historyStateWriteRule = rule(
  'Report a write of the state of a run in history outside its door files.',
  (context) => {
    const { message } = context.options[0];
    const report = (node) => context.report({ node, message });
    const checkText = (node) => {
      const text = stringText(node);
      if (text !== null && (/\bstateReason\b/.test(text) || STATE_SQL.test(text))) {
        report(node);
      }
    };
    const isCounted = (columns, refused) => holdsState(columns) || (refused && columns.unknown);
    return {
      Literal: checkText,
      TemplateLiteral: checkText,
      Identifier(node) {
        const { parent } = node;
        const isTrueKey =
          parent.type === 'Property' &&
          parent.key === node &&
          parent.value.type === 'Literal' &&
          parent.value.value === true;
        if (node.name === 'stateReason' && !isTrueKey) {
          report(node);
        }
      },
      CallExpression(node) {
        if (isOneArgumentSet(node) && columnsOf(node.arguments[0], context).unknown) {
          report(node);
        }
        for (const [columns, refused] of runTableWrite(node, context)) {
          if (columns && isCounted(columnsOf(columns, context), refused)) {
            report(node);
          }
        }
        if (
          isAssignOnRun(node, context) &&
          node.arguments.slice(1).some((source) => holdsState(columnsOf(source, context)))
        ) {
          report(node);
        }
      },
    };
  },
);

export const stateDoorRules = { 'state-write': stateWriteRule, 'history-state-write': historyStateWriteRule };
