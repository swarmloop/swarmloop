import Joi from 'joi';

/** The reuse of one job the task needs that the code already does, and the place that does it. */
interface Reuse {
  job: string;
  place: string;
}

/** Another place of the repository that does the same job, and that the task would have to edit too. */
export interface AlsoPlace {
  file: string;
  symbol: string;
}

/** A mechanism the task touches, named as the architecture map names it. */
export interface Mechanism {
  name: string;
  /** The files of the one path that stays, as read in the tree; [] when new. */
  owner: string[];
  /** The map's rule for the mechanism. */
  rule: string;
  reuse?: Reuse[];
  /** The other places that do the same job; a stored result from before them has none. */
  also?: AlsoPlace[];
  /** True for a mechanism the task needs and the tree lacks. */
  new?: boolean;
  /** One line: why no listed owner can take the case; required when new. */
  why?: string;
}

const alsoKey = Joi.array()
  .items(
    Joi.object({
      file: Joi.string().required().description('The file of the other place, named as `owner` names files'),
      symbol: Joi.string().required().description('The function or symbol that does the job there'),
    }),
  )
  .default([])
  .description(
    'One entry for each other place of the same repository that does the same job and that the task would have to edit too; [] when none. `owner` is then the files of the one path that stays',
  );

const reuseKey = Joi.array()
  .items(
    Joi.object({
      job: Joi.string().required().description('A job the task needs that the code already does'),
      place: Joi.string().required().description('The file and symbol that already does the job'),
    }),
  )
  .default([])
  .description('For each job the task needs that the code already does somewhere, that place; [] when none');

/** The `mechanisms` list of a research result: one entry per mechanism the task touches. */
export function mechanismsKey(): Joi.ArraySchema {
  return Joi.array()
    .items(
      Joi.object({
        name: Joi.string().required().description('The mechanism name the architecture map gives it'),
        owner: Joi.array()
          .items(Joi.string())
          .required()
          .description('The files that do the job today, as read in the tree; [] when the mechanism is new'),
        rule: Joi.string().required().description("The architecture map's rule for the mechanism, one line"),
        reuse: reuseKey,
        also: alsoKey,
        new: Joi.boolean()
          .default(false)
          .description('true when the task needs a mechanism the tree lacks; leave out otherwise'),
        why: Joi.string()
          .when('new', { is: true, then: Joi.required(), otherwise: Joi.optional() })
          .description('One line: why no listed owner can take the case; required when new is true'),
      }),
    )
    .description(
      'One entry per mechanism the task touches, with its architecture map name, owners and rule; [] when none',
    );
}
