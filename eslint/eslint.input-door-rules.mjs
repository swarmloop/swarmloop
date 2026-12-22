// The input door (ARCHITECTURE.md rule 21): every body, query, route parameter and socket message from outside is
// checked through input(schema). These rules read the decorators of a controller or gateway by name.
import { rule } from './eslint.door-kit.mjs';

const INPUT_DECORATORS = new Set(['Body', 'Query', 'Param', 'MessageBody']);
const INPUT_CLASSES = new Set(['Controller', 'WebSocketGateway']);

function decoratorCall(decorator) {
  const call = decorator.expression;
  return call.type === 'CallExpression' && call.callee.type === 'Identifier' ? call : null;
}

function hasDecorator(node, names) {
  return (node.decorators ?? []).some((decorator) => names.has(decoratorCall(decorator)?.callee.name));
}

function isInputCall(node) {
  return node?.type === 'CallExpression' && node.callee.type === 'Identifier' && node.callee.name === 'input';
}

function parameterDecorators(parameter) {
  const target = parameter.type === 'TSParameterProperty' ? parameter.parameter : parameter;
  return target.decorators ?? [];
}

const inputSchemaRule = rule(
  'Report an input of a controller or gateway that is not checked through input().',
  (context) => {
    const { message } = context.options[0];
    const classes = [];
    return {
      ClassDeclaration: (node) => classes.push(hasDecorator(node, INPUT_CLASSES)),
      'ClassDeclaration:exit': () => classes.pop(),
      ClassExpression: (node) => classes.push(hasDecorator(node, INPUT_CLASSES)),
      'ClassExpression:exit': () => classes.pop(),
      Decorator(node) {
        const call = decoratorCall(node);
        if (classes.at(-1) && INPUT_DECORATORS.has(call?.callee.name) && node.parent.type !== 'MethodDefinition') {
          if (!isInputCall(call.arguments.at(-1))) {
            context.report({ node, message });
          }
        }
      },
      MethodDefinition(node) {
        if (!classes.at(-1) || !hasDecorator(node, new Set(['SubscribeMessage']))) {
          return;
        }
        for (const parameter of node.value.params) {
          const decorators = parameterDecorators(parameter);
          const checked = decorators.some((decorator) => {
            const call = decoratorCall(decorator);
            if (call?.callee.name === 'ConnectedSocket') {
              return true;
            }
            // A MessageBody without input() is reported by the decorator check.
            return call?.callee.name === 'MessageBody';
          });
          if (!checked) {
            context.report({ node: parameter, message });
          }
        }
      },
    };
  },
);

export const inputDoorRules = { 'input-schema': inputSchemaRule };
