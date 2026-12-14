import Joi from 'joi';

const text = Joi.string().trim().min(1);
/** A value a person may leave empty: a form sends `org=` or `next=` when the field is blank. */
const optionalText = Joi.string().allow('');

/** `expiresInDays` of `TokenLifetime`. */
const lifetime = Joi.valid(30, 90, null).required();

export const createTokenBody = Joi.object({ name: text.required(), expiresInDays: lifetime }).required();

/** `UseTokenBody`: the length of the value is checked by the service, which the environment token also reaches. */
export const useTokenBody = Joi.object({
  name: text.required(),
  expiresInDays: lifetime,
  value: Joi.string().required(),
}).required();

/** `SetRoleBody`. */
export const setRoleBody = Joi.object({ role: Joi.valid('member', 'admin').required() }).required();

/** The OAuth application a person pastes in. */
export const applicationBody = Joi.object({ clientId: text.required(), clientSecret: text.required() }).required();

/** The body of `POST /auth/:provider/token`. */
export const tokenSignInBody = Joi.object({ token: text.required(), next: optionalText }).required();

/** The body of `PUT /connections/integrations/:id`. */
export const connectionFieldsBody = Joi.object({
  fields: Joi.object().pattern(Joi.string(), Joi.string().allow('')),
}).optional();

/** The body of `POST /connections/integrations/:id/sign-in/:session/code`. */
export const signInCodeBody = Joi.object({ code: optionalText }).optional();

export const orgQuery = Joi.object({ org: optionalText });
export const nextQuery = Joi.object({ next: optionalText });
export const createdQuery = Joi.object({ code: optionalText, state: optionalText });

/** Every key a code host sends when it redirects back after a login, an install or a denied login. */
export const callbackQuery = Joi.object({
  code: optionalText,
  state: optionalText,
  installation_id: optionalText,
  setup_action: optionalText,
  error: optionalText,
  error_description: optionalText,
  error_uri: optionalText,
});

/** A provider, host, login, integration or session name. */
export const nameParam = Joi.string();
export const tokenIdParam = Joi.number().integer();
