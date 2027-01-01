// Rules that guard a door by the structure of the code, not by one line of text. Each rule is generic and is
// registered under one key per door, because a later block that sets the same key replaces the options of an earlier
// one. The block of each door is in eslint.door-blocks.mjs.
import { propertyKey, rule } from './eslint.door-kit.mjs';
import { bindingName, candidates, isBinding, isKnownAs, memberReads, staticValues } from './eslint.door-resolve.mjs';
import { hostDoorRules } from './eslint.host-door-rules.mjs';
import { inputDoorRules } from './eslint.input-door-rules.mjs';
import { stepRowDoorRules } from './eslint.step-row-rules.mjs';
import { stateDoorRules } from './eslint.state-door-rules.mjs';

const DEFINITION_IDS = new Set([
  'FunctionDeclaration',
  'FunctionExpression',
  'ClassDeclaration',
  'ClassExpression',
  'TSInterfaceDeclaration',
  'TSTypeAliasDeclaration',
  'TSEnumDeclaration',
  'TSDeclareFunction',
  'TSModuleDeclaration',
  'VariableDeclarator',
]);
const DEFINITION_KEYS = new Set([
  'MethodDefinition',
  'PropertyDefinition',
  'AccessorProperty',
  'TSAbstractMethodDefinition',
  'TSAbstractPropertyDefinition',
  'TSMethodSignature',
  'TSPropertySignature',
]);

// A name written where something is defined is not a use of it: a method, a property or a signature, a function, a
// class or a variable, an object literal's key, the local name of an import and the exported name of a re-export.
function isDefinition(node, context) {
  const { parent } = node;
  if (DEFINITION_IDS.has(parent.type) && parent.id === node) {
    return true;
  }
  if (DEFINITION_KEYS.has(parent.type) && parent.key === node && !parent.computed) {
    return true;
  }
  if (parent.type === 'Property' && parent.key === node && !parent.computed && parent.value !== node) {
    return parent.parent.type === 'ObjectExpression';
  }
  if (parent.type === 'ImportSpecifier') {
    return parent.local === node && parent.imported !== node;
  }
  if (parent.type === 'ExportSpecifier') {
    return parent.exported === node && parent.local !== node;
  }
  const isKeyOfPattern = parent.type === 'Property' && parent.key === node;
  return !isKeyOfPattern && isBinding(node, context);
}

function importedAliases(program, names) {
  const aliases = new Set();
  for (const statement of program.body) {
    for (const specifier of statement.type === 'ImportDeclaration' ? statement.specifiers : []) {
      const imported = specifier.type === 'ImportSpecifier' ? specifier.imported.name : null;
      if (names.has(imported) && specifier.local.name !== imported) {
        aliases.add(specifier.local.name);
      }
    }
  }
  return aliases;
}

const namesRule = rule('Report a use of a name outside the files that own it.', (context) => {
  const { names: list, message } = context.options[0];
  const names = new Set(list);
  let aliases = new Set();
  const reported = new Set();
  const report = (node) => {
    if (!reported.has(node.range[0])) {
      reported.add(node.range[0]);
      context.report({ node, message });
    }
  };
  return {
    Program(program) {
      aliases = importedAliases(program, names);
    },
    Identifier(node) {
      const named = names.has(node.name) || (aliases.has(node.name) && names.has(bindingName(node, context)));
      if (named && !isDefinition(node, context)) {
        report(node);
      }
    },
    Literal(node) {
      const { parent } = node;
      if (parent.type === 'MemberExpression' && parent.property === node && parent.computed && names.has(node.value)) {
        report(node);
      }
    },
  };
});

const instanceofRule = rule('Report an instanceof test against a class that only its door may test.', (context) => {
  const { names: list, message } = context.options[0];
  const names = new Set(list);
  return {
    BinaryExpression(node) {
      if (node.operator !== 'instanceof') {
        return;
      }
      const tested = candidates(node.right, context).some((found) => {
        if (found.type === 'MemberExpression') {
          return !found.computed && names.has(found.property.name);
        }
        return found.type === 'Identifier' && names.has(bindingName(found, context));
      });
      if (tested) {
        context.report({ node: node.right, message });
      }
    },
  };
});

function isNamedMember(node, names) {
  if (node.type !== 'MemberExpression') {
    return false;
  }
  return node.computed
    ? node.property.type === 'Literal' && names.has(node.property.value)
    : names.has(node.property.name);
}

// A call of a name, through a member, a const that holds the member or a destructured name. A reference that is not
// called, such as the function handed to another function, does not call past the door.
const callsRule = rule('Report a call of a name outside the files that own it.', (context) => {
  const { names: list, message } = context.options[0];
  const names = new Set(list);
  return {
    CallExpression(node) {
      const called = candidates(node.callee, context).some((found) => {
        return (
          isNamedMember(found, names) ||
          (found.type === 'Identifier' && (names.has(found.name) || names.has(bindingName(found, context))))
        );
      });
      if (called) {
        context.report({ node: node.callee, message });
      }
    },
  };
});

function calledName(callee) {
  if (callee.type === 'Identifier') {
    return callee.name;
  }
  return callee.type === 'MemberExpression' && !callee.computed ? callee.property.name : null;
}

// A start of a run goes through the start gate: a command to resume is accepted there, and a command whose type is
// not written out in the call is sent there too, because it may be a resume.
const startGateRule = rule('Report a resume accepted outside the start gate.', (context) => {
  const { message } = context.options[0];
  return {
    CallExpression(node) {
      const name = calledName(node.callee);
      if ((name !== 'accept' && name !== 'submit') || node.arguments.length === 0) {
        return;
      }
      const values = staticValues(node.arguments[0], context);
      const onCommands =
        node.callee.type === 'MemberExpression' && isKnownAs(node.callee.object, ['CommandService'], context);
      const unknownType = onCommands && (values.length === 0 || values.includes(null));
      if (values.includes('resume') || unknownType) {
        context.report({ node, message });
      }
    },
  };
});

const membersRule = rule('Report a read of one member of one receiver.', (context) => {
  const { receivers, member, message, orUnknown } = context.options[0];
  const check = (node) => {
    for (const read of memberReads(node)) {
      if (read.member === member && isKnownAs(read.receiver, receivers, context, orUnknown)) {
        context.report({ node: read.at, message });
      }
    }
  };
  return { MemberExpression: check, VariableDeclarator: check };
});

const propertyValueRule = rule('Report an object that sets one key to one value.', (context) => {
  const { key, value, message } = context.options[0];
  return {
    Property(node) {
      if (
        node.parent.type === 'ObjectExpression' &&
        propertyKey(node) === key &&
        staticValues(node.value, context).includes(value)
      ) {
        context.report({ node, message });
      }
    },
  };
});

function matchesAt(elements, start, sequence, context) {
  return sequence.every((expected, offset) => {
    const element = elements[start + offset];
    return (
      element !== undefined &&
      element !== null &&
      element.type !== 'SpreadElement' &&
      staticValues(element, context).includes(expected)
    );
  });
}

const argSequenceRule = rule('Report a list or a call that holds one sequence of values.', (context) => {
  const { sequences, message } = context.options[0];
  const check = (node, elements) => {
    for (const sequence of sequences) {
      for (let start = 0; start + sequence.length <= elements.length; start += 1) {
        if (matchesAt(elements, start, sequence, context)) {
          context.report({ node: elements[start], message });
        }
      }
    }
  };
  return {
    ArrayExpression: (node) => check(node, node.elements),
    CallExpression: (node) => check(node, node.arguments),
    NewExpression: (node) => check(node, node.arguments),
  };
});

const STATE_KEYS = new Set(['RunState', 'SubtaskStatus', 'StateIcon']);
const ICON_TYPES = new Set(['Icon', 'SvgIconProps', 'ComponentType', 'ElementType']);

function referenceName(node) {
  if (node.type !== 'TSTypeReference') {
    return null;
  }
  return node.typeName.type === 'Identifier' ? node.typeName.name : node.typeName.right.name;
}

function isStateKey(node) {
  if (node.type === 'TSIndexedAccessType') {
    const index = node.indexType;
    return (
      referenceName(node.objectType) === 'TaskEntry' &&
      index.type === 'TSLiteralType' &&
      index.literal.value === 'status'
    );
  }
  return STATE_KEYS.has(referenceName(node));
}

function mentionsIcon(node, visitorKeys) {
  if (ICON_TYPES.has(referenceName(node))) {
    return true;
  }
  const keys = visitorKeys[node.type] ?? [];
  return keys.some((key) =>
    [node[key]].flat().some((child) => child && typeof child.type === 'string' && mentionsIcon(child, visitorKeys)),
  );
}

// A table from a state to an icon is made once, in state-icon.tsx. The type of such a table is Record<state, icon>.
const stateIconTableRule = rule('Report a second table from a run or task state to an icon.', (context) => {
  const { message } = context.options[0];
  const { visitorKeys } = context.sourceCode;
  return {
    TSTypeReference(node) {
      const params = (node.typeArguments ?? node.typeParameters)?.params ?? [];
      if (referenceName(node) !== 'Record' || params.length !== 2 || !isStateKey(params[0])) {
        return;
      }
      if (params[1].type === 'TSTypeQuery' || mentionsIcon(params[1], visitorKeys)) {
        context.report({ node, message });
      }
    },
  };
});

export const doorPlugin = {
  rules: {
    'derive-state': namesRule,
    'agent-launcher': namesRule,
    'takes-main': namesRule,
    'start-wait': callsRule,
    'start-gate-detached': callsRule,
    'outside-wait-test': instanceofRule,
    'start-gate-resume': startGateRule,
    'server-checks': membersRule,
    'log-document-artifact': membersRule,
    'by-parent': propertyValueRule,
    'log-document-kind': propertyValueRule,
    'own-change': argSequenceRule,
    'state-icon-table': stateIconTableRule,
    ...hostDoorRules,
    ...stateDoorRules,
    ...stepRowDoorRules,
    ...inputDoorRules,
  },
};
