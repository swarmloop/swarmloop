import { Injectable, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { registerSecretSource } from '../../core/files/secret-sources';
import { AppConfig } from './env';

/** Lists the database password as a secret, so no message that holds it is stored or streamed. */
@Injectable()
export class DatabaseSecrets implements OnModuleInit, OnModuleDestroy {
  private unregister: (() => void) | undefined;

  constructor(private readonly config: AppConfig) {}

  onModuleInit(): void {
    this.unregister = registerSecretSource(() => [this.config.env.DATABASE_PASSWORD]);
  }

  onModuleDestroy(): void {
    this.unregister?.();
  }
}
