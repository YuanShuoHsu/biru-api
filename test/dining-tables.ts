/** 建立 1 到 count 號內用桌，給直接用 SQL 準備資料的測試 */
export const diningTablesSql = (organizationId: string, count: number) =>
  `insert into dining_table (id, organization_id, table_number, min_party_size, max_party_size)
   select '${organizationId}-table-' || n, '${organizationId}', n, 1, 4 from generate_series(1, ${count}) n;`;
