import { Module } from '@nestjs/common';
import { APP_GUARD, ModuleRef } from '@nestjs/core';
import { StoredModels } from '../agent/models/stored-models';
import { AppConfig } from '../config/env/env';
import { resolveRepoRoot } from '../config/env/repo-root';
import { Clock } from '../core/clock';
import { HistoryModule } from '../history/history.module';
import { PeopleController } from './people/people.controller';
import { TokensController } from './tokens/tokens.controller';
import { AppReplacePolicy } from './oauth/app-replace-policy';
import { ApplicationController } from './oauth/application.controller';
import { AuthController } from './sessions/auth.controller';
import { AuthGuard } from './guard/auth.guard';
import { AuthService, OAUTH_PROVIDERS } from './sessions/auth.service';
import { CheckoutRepos } from './connections/checkout-repos';
import { ConnectionsController } from './connections/connections.controller';
import { ConnectionsService } from './connections/connections.service';
import { HostAppsService } from './oauth/host-apps.service';
import { PeopleService } from './people/people.service';
import { PersonalCredentials } from './tokens/personal-credentials.service';
import { LoginStates } from './sessions/login-states';
import { codeHostAdapters } from '../integrations/code-host/adapters';
import { StoredCredentials } from '../integrations/stored-credentials';
import { HOST_APP_STORE } from '../integrations/code-host/login/provider';
import { CodeHostRegistry } from '../integrations/code-host/code-host.registry';
import { PersonalTokens } from './tokens/personal-tokens.service';
import { SecretBox, secretKey } from './tokens/secret-box';
import { SessionService } from './sessions/session.service';
import { SignInService } from './sessions/sign-in.service';

@Module({
  imports: [HistoryModule],
  controllers: [AuthController, ApplicationController, ConnectionsController, TokensController, PeopleController],
  providers: [
    StoredModels,
    AppReplacePolicy,
    SessionService,
    CheckoutRepos,
    LoginStates,
    AuthService,
    HostAppsService,
    ConnectionsService,
    SignInService,
    ...codeHostAdapters().flatMap((adapter) => (adapter.appFlow ? [adapter.appFlow] : [])),
    { provide: HOST_APP_STORE, useExisting: HostAppsService },
    PersonalCredentials,
    { provide: StoredCredentials, useExisting: PersonalCredentials },
    PersonalTokens,
    PeopleService,
    {
      provide: SecretBox,
      useFactory: (config: AppConfig) =>
        new SecretBox(secretKey(resolveRepoRoot(config.env.SWARMLOOP_ROOT, __dirname), config.env.SWARMLOOP_SECRET)),
      inject: [AppConfig],
    },
    {
      provide: OAUTH_PROVIDERS,
      useFactory: (config: AppConfig, clock: Clock, apps: HostAppsService, modules: ModuleRef) =>
        CodeHostRegistry.loginProviders(config.env, clock, apps, (flow) => modules.get(flow, { strict: false })),
      inject: [AppConfig, Clock, HostAppsService, ModuleRef],
    },
    { provide: APP_GUARD, useClass: AuthGuard },
  ],
  exports: [
    StoredModels,
    AuthService,
    ConnectionsService,
    HostAppsService,
    PersonalCredentials,
    StoredCredentials,
    PersonalTokens,
    PeopleService,
  ],
})
export class AuthModule {}
