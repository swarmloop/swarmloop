// The step-row door (ARCHITECTURE.md rule 3): a read of step_stats takes the one definition of a finished row, from
// server/src/history/stats/finished.ts, so an open row (a status with no visit) is never read as a visit. A read is a
// repository call or a query builder on the step table, or a raw SQL text that reads it from a FROM or a JOIN.
import { rule } from './eslint.door-kit.mjs';
import { isNamed } from './eslint.door-resolve.mjs';
import { isRepositoryOf, stringText } from './eslint.state-door-rules.mjs';

const READ_METHODS = new Set([
  'find',
  'findBy',
  'findOne',
  'findOneBy',
  'findOneOrFail',
  'findOneByOrFail',
  'findAndCount',
  'findAndCountBy',
  'count',
  'countBy',
  'exists',
  'existsBy',
  'sum',
  'average',
  'minimum',
  'maximum',
  'createQueryBuilder',
  'from',
  'join',
  'innerJoin',
  'leftJoin',
  'innerJoinAndSelect',
  'leftJoinAndSelect',
  'innerJoinAndMapOne',
  'leftJoinAndMapOne',
  'innerJoinAndMapMany',
  'leftJoinAndMapMany',
]);
const FINISHED_EXPORTS = new Set(['FINISHED_ROW', 'finishedSql']);
// A FROM or a JOIN of the step table, quoted or not, in any case; a DELETE FROM is a write and is not matched.
const READ_FROM_STEP_ROWS = /(?<!DELETE\s+)\b(?:FROM|JOIN)\s+"?step_stats\b"?/gi;

function isStepEntity(node, context) {
  return isNamed(node, 'StepStatEntity', context);
}

// The step table as a receiver: the field named `stepStats`, a repository read from the entity, or a type that is one.
function isStepTable(node, context) {
  if (node.type === 'Identifier' && node.name === 'stepStats') {
    return true;
  }
  if (node.type === 'MemberExpression' && !node.computed && node.property.name === 'stepStats') {
    return true;
  }
  return isRepositoryOf(node, 'StepStatEntity', context);
}

// A call that reads the step table: a read method with the entity as an argument, or on the step table.
function isStepRead(node, context) {
  const { callee } = node;
  if (callee.type !== 'MemberExpression' || callee.computed || !READ_METHODS.has(callee.property.name)) {
    return false;
  }
  return node.arguments.some((argument) => isStepEntity(argument, context)) || isStepTable(callee.object, context);
}

// The call that holds a whole read: the chain of calls the read starts, up to the call that ends it.
function chainEnd(node) {
  let current = node;
  while (
    current.parent?.type === 'MemberExpression' &&
    current.parent.object === current &&
    current.parent.parent?.type === 'CallExpression' &&
    current.parent.parent.callee === current.parent
  ) {
    current = current.parent.parent;
  }
  return current;
}

// The local names the file gives the finished definition, imported from a path that ends in `/finished`.
function finishedNames(program) {
  const names = new Set();
  for (const statement of program.body) {
    if (statement.type !== 'ImportDeclaration' || !/\/finished$/.test(statement.source.value)) {
      continue;
    }
    for (const specifier of statement.specifiers) {
      if (specifier.type === 'ImportSpecifier' && FINISHED_EXPORTS.has(specifier.imported.name)) {
        names.add(specifier.local.name);
      }
    }
  }
  return names;
}

// Whether a subtree names the finished definition, by one of its imported names.
function namesFinished(node, names) {
  if (node.type === 'Identifier') {
    return names.has(node.name);
  }
  return Object.entries(node).some(([key, value]) => {
    if (key === 'parent' || value === null || typeof value !== 'object') {
      return false;
    }
    return Array.isArray(value)
      ? value.some((item) => item && typeof item.type === 'string' && namesFinished(item, names))
      : typeof value.type === 'string' && namesFinished(value, names);
  });
}

// Whether a raw SQL text reads the step table more often than it names the finished condition, once for each read.
function readsUnfinished(node, names) {
  const reads = [...stringText(node).matchAll(READ_FROM_STEP_ROWS)].length;
  const conditions = (node.expressions ?? []).filter(
    (expression) =>
      expression.type === 'CallExpression' &&
      expression.callee.type === 'Identifier' &&
      names.has(expression.callee.name),
  ).length;
  return reads > conditions;
}

const stepRowReadRule = rule(
  'Report a read of step_stats that does not take the finished definition of history/stats/finished.ts.',
  (context) => {
    const { message } = context.options[0];
    const report = (node) => context.report({ node, message });
    const names = finishedNames(context.sourceCode.ast);
    const checkSql = (node) => {
      if (stringText(node) !== null && readsUnfinished(node, names)) {
        report(node);
      }
    };
    return {
      Literal: checkSql,
      TemplateLiteral: checkSql,
      CallExpression(node) {
        if (isStepRead(node, context) && !namesFinished(chainEnd(node), names)) {
          report(node);
        }
      },
    };
  },
);

export const stepRowDoorRules = { 'step-stats-read': stepRowReadRule };
