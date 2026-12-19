import { BriefContent } from '../../../../features/brief';
import { RunScreen } from '../../../../features/run';

export default async function RunPage({ params }: { params: Promise<{ key: string }> }): Promise<React.ReactElement> {
  const { key } = await params;
  const runKey = decodeURIComponent(key);
  return <RunScreen runKey={runKey} brief={<BriefContent runKey={runKey} />} />;
}
