import type { DataSource } from 'typeorm';

interface PlanNode {
  'Node Type': string;
  'Index Name'?: string;
  'Relation Name'?: string;
  'Actual Rows'?: number;
  'Actual Loops'?: number;
  'Rows Removed by Filter'?: number;
  Plans?: PlanNode[];
}

function nodesOf(node: PlanNode): PlanNode[] {
  return [node, ...(node.Plans ?? []).flatMap(nodesOf)];
}

/** The rows the scans of a plan that was run visited: those they gave and those their filter dropped, once for each loop. */
function visitedBy(nodes: PlanNode[]): number {
  return nodes
    .filter((node) => node['Relation Name'])
    .reduce(
      (sum, node) =>
        sum + ((node['Actual Rows'] ?? 0) + (node['Rows Removed by Filter'] ?? 0)) * (node['Actual Loops'] ?? 1),
      0,
    );
}

/**
 * The plan PostgreSQL gives a statement, with sequential scans off so the few rows of a test do not hide an index:
 * the names of the indexes it reads and the tables it scans in order, and, from running it once, the rows its scans visit.
 * The statement must be a read: it is run, and the run is rolled back.
 */
export async function queryPlan(
  dataSource: DataSource,
  sql: string,
  parameters: unknown[] = [],
): Promise<{ indexes: string[]; sequentialScans: string[]; visited: number }> {
  const runner = dataSource.createQueryRunner();
  try {
    await runner.startTransaction();
    await runner.query('SET LOCAL enable_seqscan = off');
    const [row] = (await runner.query(`EXPLAIN (FORMAT JSON) ${sql}`, parameters)) as {
      'QUERY PLAN': { Plan: PlanNode }[];
    }[];
    const [ran] = (await runner.query(`EXPLAIN (ANALYZE, FORMAT JSON) ${sql}`, parameters)) as {
      'QUERY PLAN': { Plan: PlanNode }[];
    }[];
    await runner.rollbackTransaction();
    const nodes = nodesOf(row['QUERY PLAN'][0].Plan);
    return {
      visited: visitedBy(nodesOf(ran['QUERY PLAN'][0].Plan)),
      indexes: nodes.flatMap((node) => (node['Index Name'] ? [node['Index Name']] : [])),
      sequentialScans: nodes.flatMap((node) =>
        node['Node Type'] === 'Seq Scan' && node['Relation Name'] ? [node['Relation Name']] : [],
      ),
    };
  } finally {
    await runner.release();
  }
}
