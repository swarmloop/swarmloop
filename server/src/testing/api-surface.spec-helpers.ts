import type { Provider, Type } from '@nestjs/common';

/** What `ApiModule` declares, read from its module metadata: the controllers of every route and the providers they need. */
interface ApiSurface {
  controllers: Type[];
  providers: Provider[];
}

/**
 * The controllers and the providers of `ApiModule`. The module is loaded here, when a spec asks, because loading it
 * reads the environment, and a spec sets that environment after it has imported this file.
 */
export async function apiSurface(): Promise<ApiSurface> {
  const { ApiModule } = await import('../api/api.module');
  return {
    controllers: (Reflect.getMetadata('controllers', ApiModule) ?? []) as Type[],
    providers: (Reflect.getMetadata('providers', ApiModule) ?? []) as Provider[],
  };
}
