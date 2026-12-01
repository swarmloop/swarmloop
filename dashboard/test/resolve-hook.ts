import { register } from 'node:module';

/** Plain node with type stripping loads neither `@contract/*` nor a relative path without its extension; vitest loads both on its own. */
const RESOLVE_HOOK = `
let contract;
export function initialize(data) { contract = data.contract; }
export function resolve(specifier, context, next) {
  if (specifier.startsWith('@contract/')) {
    return next(new URL(specifier.slice('@contract/'.length) + '.ts', contract).href, context);
  }
  if (/^\\.\\.?\\//.test(specifier) && !/\\.(?:[cm]?[jt]sx?|json)$/.test(specifier)) {
    return next(specifier + '.ts', context);
  }
  return next(specifier, context);
}
`;

register(`data:text/javascript,${encodeURIComponent(RESOLVE_HOOK)}`, {
  parentURL: import.meta.url,
  data: { contract: new URL('../../server/src/contract/', import.meta.url).href },
});
