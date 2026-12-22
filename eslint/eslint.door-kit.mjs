// What the door rule files share: the shape of a rule, and the name of a property key.

export function rule(description, create) {
  return { meta: { type: 'problem', schema: [{ type: 'object' }], docs: { description } }, create };
}

// The name of a key written out in an object literal or a pattern; null for a computed key.
export function propertyKey(property) {
  if (property.computed) {
    return null;
  }
  return property.key.type === 'Identifier' ? property.key.name : String(property.key.value);
}
