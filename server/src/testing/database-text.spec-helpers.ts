import type { DataSource } from 'typeorm';

/** The tables of the public schema. */
export async function tableNames(dataSource: DataSource): Promise<string[]> {
  const found = await dataSource.query<{ table_name: string }[]>(
    `SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE' ORDER BY table_name`,
  );
  return found.map((row) => row.table_name);
}

/** The tables with a row that holds `text` in any column. */
export async function tablesHolding(dataSource: DataSource, text: string): Promise<string[]> {
  const holding: string[] = [];
  for (const name of await tableNames(dataSource)) {
    const dump = JSON.stringify(await dataSource.query(`SELECT * FROM "${name}"`));
    if (dump.includes(text)) holding.push(name);
  }
  return holding;
}
