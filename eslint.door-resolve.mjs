// Where a value comes from, for the door rules. It reads one file through the scope analysis of the parser and never
// loads type information, so `npx eslint .` runs it as it is. A parameter, a member without an initializer and a name
// that is not declared are returned as themselves: their origin is unknown to it.

const TRANSPARENT = new Set(['TSNonNullExpression', 'TSAsExpression', 'TSSatisfiesExpression', 'TSTypeAssertion']);
const NOTHING = new Set(['TSNullKeyword', 'TSUndefinedKeyword']);

function findVariable(identifier, context) {
  for (let scope = context.sourceCode.getScope(identifier); scope; scope = scope.upper) {
    const variable = scope.set.get(identifier.name);
    if (variable) {
      return variable;
    }
  }
  return null;
}

// A write that sets the whole variable to one expression: its declaration, or `name = value`.
function isPlainWrite(reference) {
  if (!reference.isWrite() || !reference.writeExpr) {
    return false;
  }
  const { identifier, writeExpr } = reference;
  const { parent } = identifier;
  if (parent.type === 'VariableDeclarator') {
    return parent.init === writeExpr;
  }
  return parent.type === 'AssignmentExpression' && parent.operator === '=' && parent.left === identifier;
}

// What a const, a let or a var was set to, each time it was written.
function assignedValues(variable) {
  const [definition] = variable.defs;
  if (variable.defs.length !== 1 || definition.type !== 'Variable' || definition.node.id.type !== 'Identifier') {
    return [];
  }
  return variable.references.filter(isPlainWrite).map((reference) => reference.writeExpr);
}

function classOf(node) {
  for (let current = node.parent; current; current = current.parent) {
    if (current.type === 'ClassBody') {
      return current;
    }
  }
  return null;
}

function fieldInitializer(node) {
  const body = classOf(node);
  const field = body?.body.find(
    (member) => member.type === 'PropertyDefinition' && !member.computed && member.key.name === node.property.name,
  );
  return field?.value ?? null;
}

// The expressions a value can be: both sides of a condition or a logical operator, what a const, a let or a var was
// set to, and the initializer of a class field read as `this.field`.
export function candidates(node, context, seen = new Set()) {
  if (seen.has(node)) {
    return [];
  }
  seen.add(node);
  if (TRANSPARENT.has(node.type)) {
    return candidates(node.expression, context, seen);
  }
  if (node.type === 'ChainExpression') {
    return candidates(node.expression, context, seen);
  }
  if (node.type === 'AwaitExpression') {
    return candidates(node.argument, context, seen);
  }
  if (node.type === 'ConditionalExpression') {
    return [...candidates(node.consequent, context, seen), ...candidates(node.alternate, context, seen)];
  }
  if (node.type === 'LogicalExpression') {
    return [...candidates(node.left, context, seen), ...candidates(node.right, context, seen)];
  }
  if (node.type === 'Identifier') {
    const variable = findVariable(node, context);
    const values = variable ? assignedValues(variable) : [];
    return values.length > 0 ? values.flatMap((value) => candidates(value, context, seen)) : [node];
  }
  if (node.type === 'MemberExpression' && node.object.type === 'ThisExpression' && !node.computed) {
    const initial = fieldInitializer(node);
    return initial ? candidates(initial, context, seen) : [node];
  }
  return [node];
}

// The name an identifier has where it was declared: the imported name of an import, so an alias resolves.
export function bindingName(identifier, context) {
  const variable = findVariable(identifier, context);
  const [definition] = variable ? variable.defs : [];
  if (definition?.type !== 'ImportBinding') {
    return identifier.name;
  }
  const specifier = definition.node;
  if (specifier.type !== 'ImportSpecifier') {
    return identifier.name;
  }
  return specifier.imported.type === 'Identifier' ? specifier.imported.name : String(specifier.imported.value);
}

// Types that only wrap another type: the value is known by the type they wrap.
const WRAPPERS = new Set(['Pick', 'Omit', 'Partial', 'Required', 'Readonly', 'NonNullable', 'Promise']);

function typeInfo(typeNode) {
  if (!typeNode) {
    return null;
  }
  switch (typeNode.type) {
    case 'TSTypeAnnotation':
      return typeInfo(typeNode.typeAnnotation);
    case 'TSTypeOperator':
      return typeInfo(typeNode.typeAnnotation);
    case 'TSTypeLiteral':
      return { name: null, args: [], node: typeNode };
    case 'TSArrayType':
      return { name: 'Array', args: [typeInfo(typeNode.elementType)], node: typeNode };
    case 'TSUnionType': {
      const members = typeNode.types.filter((member) => !NOTHING.has(member.type));
      return members.length === 1 ? typeInfo(members[0]) : null;
    }
    case 'TSTypeReference': {
      const name = typeNode.typeName.type === 'Identifier' ? typeNode.typeName.name : typeNode.typeName.right.name;
      const params = (typeNode.typeArguments ?? typeNode.typeParameters)?.params ?? [];
      if (WRAPPERS.has(name) && params.length > 0) {
        return typeInfo(params[0]);
      }
      return { name, args: params.map(typeInfo), node: typeNode };
    }
    default:
      return null;
  }
}

function decoratorType(decorators = []) {
  for (const { expression } of decorators) {
    const isInject = expression.type === 'CallExpression' && expression.callee.name === 'InjectRepository';
    if (isInject && expression.arguments[0]?.type === 'Identifier') {
      return { name: 'Repository', args: [{ name: expression.arguments[0].name, args: [], node: null }], node: null };
    }
  }
  return null;
}

function parameterType(identifier) {
  const property = identifier.parent?.type === 'TSParameterProperty' ? identifier.parent : null;
  return (
    decoratorType(identifier.decorators) ?? decoratorType(property?.decorators) ?? typeInfo(identifier.typeAnnotation)
  );
}

function variableType(identifier, context) {
  const variable = findVariable(identifier, context);
  const [definition] = variable ? variable.defs : [];
  if (definition?.type === 'Parameter') {
    return parameterType(definition.name);
  }
  const declarator = definition?.type === 'Variable' ? definition.node : null;
  return declarator?.id.type === 'Identifier' ? typeInfo(declarator.id.typeAnnotation) : null;
}

function propertyType(member, name) {
  if (member.type === 'PropertyDefinition' && member.key.name === name) {
    return decoratorType(member.decorators) ?? typeInfo(member.typeAnnotation);
  }
  if (member.type !== 'MethodDefinition' || member.kind !== 'constructor') {
    return null;
  }
  for (const parameter of member.value.params) {
    if (parameter.type === 'TSParameterProperty' && parameter.parameter.name === name) {
      return parameterType(parameter.parameter);
    }
  }
  return null;
}

function thisMemberType(node) {
  const body = classOf(node);
  if (!body || node.computed || node.property.type !== 'Identifier') {
    return null;
  }
  for (const member of body.body) {
    const type = propertyType(member, node.property.name);
    if (type) {
      return type;
    }
  }
  return null;
}

// The members a type declares, when it is written out here: a type literal, or an interface or alias of this file.
function typeMembers(typeNode, context) {
  if (typeNode.type === 'TSTypeLiteral') {
    return typeNode.members;
  }
  if (typeNode.type !== 'TSTypeReference' || typeNode.typeName.type !== 'Identifier') {
    return [];
  }
  const variable = findVariable(typeNode.typeName, context);
  const declaration = variable?.defs.find((definition) => definition.type === 'Type')?.node;
  if (declaration?.type === 'TSInterfaceDeclaration') {
    return declaration.body.body;
  }
  return declaration?.type === 'TSTypeAliasDeclaration' ? typeMembers(declaration.typeAnnotation, context) : [];
}

function memberType(type, name, context) {
  const members = type.node ? typeMembers(type.node, context) : [];
  const member = members.find((found) => found.type === 'TSPropertySignature' && found.key.name === name);
  return member ? typeInfo(member.typeAnnotation) : null;
}

function directType(node, context) {
  if (node.type === 'Identifier') {
    return variableType(node, context);
  }
  if (node.type === 'MemberExpression' && node.object.type === 'ThisExpression') {
    return thisMemberType(node);
  }
  if (node.type === 'MemberExpression' && !node.computed) {
    const base = declaredType(node.object, context);
    return base ? memberType(base, node.property.name, context) : null;
  }
  if (node.type === 'NewExpression' && node.callee.type === 'Identifier') {
    return { name: bindingName(node.callee, context), args: [], node: null };
  }
  return null;
}

// The declared type of a value as { name, args }: an annotation, a decorator that names the entity of a repository,
// a class property or constructor parameter of `this.x`, a member of a type written out in the file, or what a
// variable was set to. The result of a call has none, a Nest `.get(Class)` included.
export function declaredType(node, context) {
  if (node.type === 'TSAsExpression' || node.type === 'TSSatisfiesExpression' || node.type === 'TSTypeAssertion') {
    return typeInfo(node.typeAnnotation);
  }
  const own = directType(node, context);
  if (own) {
    return own;
  }
  for (const found of candidates(node, context)) {
    const type = directType(found, context);
    if (type) {
      return type;
    }
  }
  return null;
}

// The string and boolean values a node can have, one entry for each way it can be built; null for a way that is not
// a literal. An empty answer cannot happen: a node always has at least one way.
export function staticValues(node, context) {
  return candidates(node, context).map((found) => {
    if (found.type === 'Literal' && ['string', 'boolean'].includes(typeof found.value)) {
      return found.value;
    }
    if (found.type === 'TemplateLiteral' && found.expressions.length === 0) {
      return found.quasis[0].value.cooked;
    }
    return null;
  });
}

// True when a value is the imported or declared name given, however it was held: an alias, or a const.
export function isNamed(node, name, context) {
  return (
    node !== undefined &&
    candidates(node, context).some((found) => found.type === 'Identifier' && bindingName(found, context) === name)
  );
}

// True when a value is known by one of the names: its declared type, or the declared name of an imported value it
// was set to. With `orUnknown` a value of no known type counts too: a door that guards a service reads a value it
// cannot place as that service.
export function isKnownAs(node, names, context, orUnknown = false) {
  const type = declaredType(node, context);
  const known = new Set(type ? [type.name] : []);
  for (const found of candidates(node, context)) {
    if (found.type === 'Identifier') {
      known.add(bindingName(found, context));
    }
  }
  return names.some((name) => known.has(name)) || (orUnknown && type === null);
}

// The first place a variable, a parameter or an import was declared, as the scope analysis describes it.
export function definitionOf(identifier, context) {
  const variable = findVariable(identifier, context);
  return variable ? (variable.defs[0] ?? null) : null;
}

// True when the identifier is where a variable, a parameter or an import is declared, not a use of it.
export function isBinding(identifier, context) {
  const variable = findVariable(identifier, context);
  return variable !== null && variable.defs.some((definition) => definition.name === identifier);
}

function keyName(key) {
  if (key.type === 'Identifier') {
    return key.name;
  }
  return key.type === 'Literal' ? String(key.value) : null;
}

// What a node reads from a value: `receiver.member`, called or not, and `const { member } = receiver`.
export function memberReads(node) {
  if (node.type === 'MemberExpression') {
    const name = node.computed
      ? node.property.type === 'Literal'
        ? String(node.property.value)
        : null
      : node.property.name;
    return name === null ? [] : [{ member: name, receiver: node.object, at: node.property }];
  }
  if (node.type !== 'VariableDeclarator' || node.id.type !== 'ObjectPattern' || !node.init) {
    return [];
  }
  return node.id.properties
    .filter((property) => property.type === 'Property' && !property.computed)
    .map((property) => ({ member: keyName(property.key), receiver: node.init, at: property.key }))
    .filter((read) => read.member !== null);
}

const FUNCTIONS = new Set(['FunctionDeclaration', 'FunctionExpression', 'ArrowFunctionExpression']);

function returnsOf(node, keys, found) {
  if (node.type === 'ReturnStatement') {
    if (node.argument) {
      found.push(node.argument);
    }
    return;
  }
  for (const key of keys[node.type] ?? []) {
    for (const child of [node[key]].flat()) {
      if (child && typeof child.type === 'string' && !FUNCTIONS.has(child.type)) {
        returnsOf(child, keys, found);
      }
    }
  }
}

function localFunction(callee, context) {
  if (FUNCTIONS.has(callee.type)) {
    return callee;
  }
  return callee.type === 'Identifier' && definitionOf(callee, context)?.type === 'FunctionName'
    ? definitionOf(callee, context).node
    : null;
}

// What a call of a function written in this file returns, as the expressions of its return statements; null when the
// function is not written in this file.
export function returnedValues(call, context) {
  for (const callee of candidates(call.callee, context)) {
    const fn = localFunction(callee, context);
    if (fn && fn.body.type !== 'BlockStatement') {
      return [fn.body];
    }
    if (fn) {
      const found = [];
      returnsOf(fn.body, context.sourceCode.visitorKeys, found);
      return found;
    }
  }
  return null;
}
