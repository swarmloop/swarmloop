import type { DataSource } from 'typeorm';

interface PlanNode {
  'Node Type': string;
  'Index Name'?: string;
  'Relation Name'?: string;
  Plans?: PlanNode[];
}

function nodesOf(node: PlanNode): PlanNode[] {
  return [node, ...(node.Plans ?? []).flatMap(nodesOf)];
}

/**
 * The plan PostgreSQL gives a statement, with sequential scans off so the few rows of a test do not hide an index:
 * the names of the indexes it reads and the tables it scans in order.
 */
export async function queryPlan(
  dataSource: DataSource,
  sql: string,
  parameters: unknown[] = [],
): Promise<{ indexes: string[]; sequentialScans: string[] }> {
  const runner = dataSource.createQueryRunner();
  try {
    await runner.startTransaction();
    await runner.query('SET LOCAL enable_seqscan = off');
    const [row] = (await runner.query(`EXPLAIN (FORMAT JSON) ${sql}`, parameters)) as {
      'QUERY PLAN': { Plan: PlanNode }[];
    }[];
    await runner.rollbackTransaction();
    const nodes = nodesOf(row['QUERY PLAN'][0].Plan);
    return {
      indexes: nodes.flatMap((node) => (node['Index Name'] ? [node['Index Name']] : [])),
      sequentialScans: nodes.flatMap((node) =>
        node['Node Type'] === 'Seq Scan' && node['Relation Name'] ? [node['Relation Name']] : [],
      ),
    };
  } finally {
    await runner.release();
  }
}
