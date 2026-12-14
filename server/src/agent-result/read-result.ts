import { parseResultBlock } from '../contract/documents/result-block';
import type { ResultDefinition } from './result-definition';

type ResultRead = { ok: true; value: unknown } | { ok: false; errors: string[] };

/** Reads the result block of a final message and checks it against the schema. Every error is returned. */
export function readResult(definition: ResultDefinition, finalMessage: string): ResultRead {
  const parsed = parseResultBlock(finalMessage);
  if (!parsed.ok) {
    return { ok: false, errors: [parsed.error] };
  }
  const checked = definition.schema.validate(parsed.value, { abortEarly: false, allowUnknown: false });
  const { error } = checked;
  if (error) {
    return {
      ok: false,
      errors: error.details.map((detail) => `${detail.path.join('.') || 'result'}: ${detail.message}`),
    };
  }
  return { ok: true, value: checked.value as unknown };
}
