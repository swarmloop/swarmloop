import { RunWithBrief } from './run-with-brief';

export default async function RunPage({ params }: { params: Promise<{ key: string }> }): Promise<React.ReactElement> {
  const { key } = await params;
  return <RunWithBrief runKey={decodeURIComponent(key)} />;
}
