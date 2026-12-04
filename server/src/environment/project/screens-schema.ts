import { posix } from 'path';
import Joi from 'joi';
import type { DesignConfig, ScreensConfig } from '../image/manifest-types';

export const DEFAULT_DESIGN: DesignConfig = { rules: 'DESIGN.md', approval: 'person', mockups: 'design/mockups/' };

/** A path inside the repository: relative, normalised and never leaving it. */
export const repoPath = (key: string): Joi.StringSchema =>
  Joi.string()
    .min(1)
    .custom((value: string, helpers) =>
      !posix.isAbsolute(value) && !value.split('/').includes('..')
        ? value
        : helpers.message({ custom: `"${key}" must be a path inside the repository` }),
    );

const size = Joi.object({
  width: Joi.number().integer().min(1).required(),
  height: Joi.number().integer().min(1).required(),
});

const page = Joi.object({
  name: Joi.string()
    .pattern(/^[a-z0-9][a-z0-9-]*$/)
    .required()
    .messages({ 'string.pattern.base': '"name" must be a file-name-safe slug (lowercase letters, digits and "-")' }),
  path: Joi.string().pattern(/^\//).required().messages({ 'string.pattern.base': '"path" must start with "/"' }),
  sizes: Joi.array().items(size).min(1).required(),
  // Accepted and dropped on read, so both the running server (which requires it) and this build accept the config.
  // Removing it is the backlog item drop-screens-paths.
  paths: Joi.array().items(Joi.string().min(1)).strip(),
});

const signIn = Joi.alternatives().try(
  Joi.object({
    page: Joi.string().min(1).required(),
    fields: Joi.object().pattern(Joi.string().min(1), Joi.string().allow('')).required(),
    submit: Joi.string().min(1).required(),
  }),
  Joi.object({ command: Joi.string().min(1).required() }),
);

export const screensSchema = Joi.object({
  serve: Joi.string().min(1).required(),
  url: Joi.string().min(1).required(),
  pages: Joi.array().items(page).min(1).required(),
  signIn,
  fonts: Joi.array().items(repoPath('fonts')),
  hosts: Joi.array().items(Joi.string().min(1)),
});

export const designSchema = Joi.object({
  rules: repoPath('design.rules'),
  approval: Joi.string().valid('person', 'planner', 'agent'),
  mockups: repoPath('design.mockups'),
});

/** The design section with its defaults, or undefined when the manifest names neither `design` nor `screens`. */
export function resolvedDesign(
  design: Partial<DesignConfig> | undefined,
  screens: ScreensConfig | undefined,
): DesignConfig | undefined {
  return design || screens ? { ...DEFAULT_DESIGN, ...design } : undefined;
}
