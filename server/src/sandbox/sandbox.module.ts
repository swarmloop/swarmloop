import { Module } from '@nestjs/common';
import { AppConfig } from '../config/env/env';
import { ContainerGate } from './containers/container-gate';
import { RunningWork } from './containers/running-work';
import { RendererClient } from './render/renderer-client';
import { SandboxService } from './sandbox.service';

@Module({
  providers: [
    ContainerGate,
    RunningWork,
    SandboxService,
    {
      provide: RendererClient,
      useFactory: (config: AppConfig, sandbox: SandboxService) =>
        new RendererClient({ cdpUrl: config.env.RENDERER_CDP_URL, egress: () => sandbox.egress() }),
      inject: [AppConfig, SandboxService],
    },
  ],
  exports: [ContainerGate, RunningWork, SandboxService, RendererClient],
})
export class SandboxModule {}
