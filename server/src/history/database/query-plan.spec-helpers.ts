import type { DataSource, QueryRunner } from 'typeorm';

interface PlanNode {
  'Node Type': string;
  'Index Name'?: string;
  'Index Cond'?: string;
  'Relation Name'?: string;
  'Actual Rows'?: number;
  'Actual Loops'?: number;
  'Rows Removed by Filter'?: number;
  'Shared Hit Blocks'?: number;
  'Shared Read Blocks'?: number;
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

const INDEX_SCANS = ['Index Scan', 'Index Only Scan', 'Bitmap Index Scan'];
const created = new WeakSet<DataSource>();

/** Makes pageinspect, which tells how deep an index is, once for each data source. A database that cannot have it fails the spec: nothing is skipped. */
async function withPageInspect(dataSource: DataSource): Promise<void> {
  if (created.has(dataSource)) return;
  try {
    await dataSource.query('CREATE EXTENSION IF NOT EXISTS pageinspect');
  } catch (error) {
    const database = String(dataSource.options.database);
    throw new Error(
      `The plan of a statement needs the pageinspect extension in the test database "${database}": ${(error as Error).message}`,
    );
  }
  created.add(dataSource);
}

/** How many times a seek of the index condition starts at the root: one for each value of each `= ANY (list)` it holds, as a btree starts again for each. */
function startsOf(condition: string | undefined): number {
  const lists = [...(condition ?? '').matchAll(/= ANY \('\{([^}]*)\}'/g)];
  return lists.reduce((starts, [, values]) => starts * (values === '' ? 1 : values.split(',').length), 1);
}

/** The levels each index scan of a plan that was run descended: its loops and the starts of its seek, times the levels of its index, which pageinspect reads from the database now. */
async function descendedBy(runner: QueryRunner, nodes: PlanNode[]): Promise<number> {
  const levels = new Map<string, number>();
  let descended = 0;
  for (const node of nodes) {
    const index = node['Index Name'];
    if (!INDEX_SCANS.includes(node['Node Type']) || index === undefined) continue;
    if (!levels.has(index)) {
      const [meta] = (await runner.query('SELECT level FROM bt_metap($1)', [`"${index}"`])) as { level: number }[];
      levels.set(index, Number(meta.level));
    }
    descended += (node['Actual Loops'] ?? 1) * startsOf(node['Index Cond']) * levels.get(index)!;
  }
  return descended;
}

/**
 * The plan PostgreSQL gives a statement, with sequential scans off so the few rows of a test do not hide an index:
 * the names of the indexes it reads and the tables it scans in order, and, from running it once, the rows its scans visit,
 * the blocks it reads (shared hits and reads, planning left out) and the levels of the indexes its seeks descend.
 * The statement must be a read: it is run, and the run is rolled back.
 */
export async function queryPlan(
  dataSource: DataSource,
  sql: string,
  parameters: unknown[] = [],
): Promise<{ indexes: string[]; sequentialScans: string[]; visited: number; blocks: number; descended: number }> {
  await withPageInspect(dataSource);
  const runner = dataSource.createQueryRunner();
  try {
    await runner.startTransaction();
    await runner.query('SET LOCAL enable_seqscan = off');
    const [row] = (await runner.query(`EXPLAIN (FORMAT JSON) ${sql}`, parameters)) as {
      'QUERY PLAN': { Plan: PlanNode }[];
    }[];
    const [ran] = (await runner.query(`EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ${sql}`, parameters)) as {
      'QUERY PLAN': { Plan: PlanNode }[];
    }[];
    const analysed = ran['QUERY PLAN'][0].Plan;
    const descended = await descendedBy(runner, nodesOf(analysed));
    await runner.rollbackTransaction();
    const nodes = nodesOf(row['QUERY PLAN'][0].Plan);
    return {
      visited: visitedBy(nodesOf(analysed)),
      blocks: (analysed['Shared Hit Blocks'] ?? 0) + (analysed['Shared Read Blocks'] ?? 0),
      descended,
      indexes: nodes.flatMap((node) => (node['Index Name'] ? [node['Index Name']] : [])),
      sequentialScans: nodes.flatMap((node) =>
        node['Node Type'] === 'Seq Scan' && node['Relation Name'] ? [node['Relation Name']] : [],
      ),
    };
  } finally {
    await runner.release();
  }
}
