import { Module } from '@nestjs/common';
import { AppConfig } from '../config/env/env';
import { CheckNetworks } from './containers/check-network';
import { ContainerGate } from './containers/container-gate';
import { RunningWork } from './containers/running-work';
import { WorkRoom } from './limits/work-room';
import { RendererClient } from './render/renderer-client';
import { SandboxService } from './sandbox.service';

@Module({
  providers: [
    ContainerGate,
    RunningWork,
    { provide: WorkRoom, useFactory: (work: RunningWork) => new WorkRoom(work), inject: [RunningWork] },
    SandboxService,
    {
      provide: RendererClient,
      useFactory: (config: AppConfig, sandbox: SandboxService) =>
        new RendererClient({ cdpUrl: config.env.RENDERER_CDP_URL, egress: () => sandbox.egress() }),
      inject: [AppConfig, SandboxService],
    },
    {
      provide: CheckNetworks,
      useFactory: (sandbox: SandboxService) =>
        new CheckNetworks({
          docker: (args, timeoutMs) => sandbox.run(args, timeoutMs),
          egress: () => sandbox.egress(),
          ready: (runtime) => sandbox.assertReady(runtime),
        }),
      inject: [SandboxService],
    },
  ],
  exports: [ContainerGate, RunningWork, WorkRoom, SandboxService, RendererClient, CheckNetworks],
})
export class SandboxModule {}
