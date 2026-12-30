import { posix } from 'path';
import Joi from 'joi';
import type { ColorScheme } from '../../../contract/documents/run-files';
import type { DesignConfig, ScreensConfig } from '../../image/manifest-types';

export const DEFAULT_DESIGN: DesignConfig = { rules: 'DESIGN.md', approval: 'person', tolerance: 0.1 };

/** The sizes of a drawing of a screen that has no page yet, and of a page the screens lack. */
export const DEFAULT_SIZES = [
  { width: 1440, height: 900 },
  { width: 390, height: 844 },
];

/** Whether a path is relative and never leaves the repository. */
export const insideRepository = (path: string): boolean => !posix.isAbsolute(path) && !path.split('/').includes('..');

/** A path inside the repository: relative, normalised and never leaving it. */
export const repoPath = (key: string): Joi.StringSchema =>
  Joi.string()
    .min(1)
    .custom((value: string, helpers) =>
      insideRepository(value) ? value : helpers.message({ custom: `"${key}" must be a path inside the repository` }),
    );

const size = Joi.object({
  width: Joi.number().integer().min(1).required(),
  height: Joi.number().integer().min(1).required(),
});

/** An answer of a page's own request that is right although it is a refusal or empty: a status from 400 to 599, or `empty`. */
const stated = Joi.object({
  method: Joi.string()
    .pattern(/^[A-Z]+$/)
    .required()
    .messages({ 'string.pattern.base': '"method" must be an upper-case HTTP method, such as GET' }),
  path: Joi.string().pattern(/^\//).required().messages({ 'string.pattern.base': '"path" must start with "/"' }),
  status: Joi.any()
    .custom((value: unknown, helpers) => {
      const ok =
        value === 'empty' || (typeof value === 'number' && Number.isInteger(value) && value >= 400 && value <= 599);
      return ok ? value : helpers.message({ custom: '"status" must be an integer from 400 to 599, or "empty"' });
    })
    .required(),
});

const page = Joi.object({
  name: Joi.string()
    .pattern(/^[a-z0-9][a-z0-9-]*$/)
    .required()
    .messages({ 'string.pattern.base': '"name" must be a file-name-safe slug (lowercase letters, digits and "-")' }),
  path: Joi.string().pattern(/^\//).required().messages({ 'string.pattern.base': '"path" must start with "/"' }),
  sizes: Joi.array().items(size).min(1).required(),
  answers: Joi.array().items(stated),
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
  build: Joi.string().min(1),
  serve: Joi.string().min(1).required(),
  url: Joi.string().min(1).required(),
  pages: Joi.array().items(page).min(1).required(),
  signIn,
  fonts: Joi.array().items(repoPath('fonts')),
  hosts: Joi.array().items(Joi.string().min(1)),
  schemes: Joi.array().items(Joi.string().valid('light', 'dark')).min(1).unique(),
});

export const designSchema = Joi.object({
  rules: repoPath('design.rules'),
  approval: Joi.string().valid('person', 'planner', 'agent'),
  compare: Joi.string().valid('pixels', 'eye'),
  tolerance: Joi.number().min(0).max(100),
  mockups: repoPath('design.mockups'),
});

/** The colour schemes the screens draw in: the ones the manifest names, or `light` alone. */
export function screenSchemes(screens: ScreensConfig | undefined): ColorScheme[] {
  return screens?.schemes ?? ['light'];
}

/** The design section with its defaults, or undefined when the manifest names neither `design` nor `screens`. */
export function resolvedDesign(
  design: Partial<DesignConfig> | undefined,
  screens: ScreensConfig | undefined,
): DesignConfig | undefined {
  if (!design && !screens) {
    return undefined;
  }
  const { rules, approval, tolerance, compare } = { ...DEFAULT_DESIGN, ...design };
  return { rules, approval, tolerance, ...(compare ? { compare } : {}) };
}
