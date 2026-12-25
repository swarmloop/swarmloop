import { ReportPage } from '../../../../../features/run';

export default async function RunReportPage({
  params,
}: {
  params: Promise<{ key: string }>;
}): Promise<React.ReactElement> {
  const { key } = await params;
  return <ReportPage runKey={decodeURIComponent(key)} />;
}
