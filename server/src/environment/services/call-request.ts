import Joi from 'joi';

const DEFAULT_TIMEOUT_MS = 60_000;
const MAX_TIMEOUT_MS = 600_000;

/** The body of `POST /exec`: a command in a named service. */
interface ExecRequest {
  service: string;
  args: string[];
  input?: string;
  env?: Record<string, string>;
  timeoutMs: number;
}

/** The body of `POST /restart`. */
interface RestartRequest {
  service: string;
}

export type Parsed<T> = { ok: true; value: T } | { ok: false; error: string };

// A name this step or check lacks is refused by the handler's lookup with its reason, not as a malformed field.
const service = Joi.string().min(1).required();

const execSchema = Joi.object({
  service,
  args: Joi.array().items(Joi.string()).min(1).required(),
  input: Joi.string().allow(''),
  env: Joi.object().pattern(/^[A-Za-z_][A-Za-z0-9_]*$/, Joi.string().allow('')),
  timeoutMs: Joi.number().integer().min(1).max(MAX_TIMEOUT_MS).default(DEFAULT_TIMEOUT_MS),
});

const restartSchema = Joi.object({ service });

function parse<T>(schema: Joi.ObjectSchema, body: unknown): Parsed<T> {
  const { error, value } = schema.validate(body, { abortEarly: true, allowUnknown: false, convert: false }) as {
    error?: Joi.ValidationError;
    value: T;
  };
  return error ? { ok: false, error: error.details[0]?.message ?? error.message } : { ok: true, value };
}

export function parseExecRequest(body: unknown): Parsed<ExecRequest> {
  return parse<ExecRequest>(execSchema, body);
}

export function parseRestartRequest(body: unknown): Parsed<RestartRequest> {
  return parse<RestartRequest>(restartSchema, body);
}
