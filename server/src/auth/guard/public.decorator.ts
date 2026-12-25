import { SetMetadata } from '@nestjs/common';

export const PUBLIC_KEY = 'swarmloop:public';
export const OWN_CREDENTIALS_KEY = 'swarmloop:own-credentials';

/** Marks a controller as open to anyone. Only the health check and the login routes carry it. */
export const Public = (): ClassDecorator => SetMetadata(PUBLIC_KEY, true);

/** Marks a route that checks its own credentials, because it lets in more than a session: the global guard leaves it to the route. */
export const ChecksOwnCredentials = (): MethodDecorator => SetMetadata(OWN_CREDENTIALS_KEY, true);
