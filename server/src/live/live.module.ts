import { Global, Module } from '@nestjs/common';
import { LiveHub } from './live.hub';
import { LiveWatches } from './watch-registry';

@Global()
@Module({
  providers: [LiveHub, LiveWatches],
  exports: [LiveHub, LiveWatches],
})
export class LiveModule {}
