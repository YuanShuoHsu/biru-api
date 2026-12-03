import { getTableName, is } from 'drizzle-orm';
import { getTableConfig, PgTable } from 'drizzle-orm/pg-core';

import * as schema from '../db/schema/index.js';

import { RESTORE_PERMISSIONS } from './deleted-record-tables.js';

describe('RESTORE_PERMISSIONS', () => {
  it('門市成員能還原的資料表，其連帶刪除的子表也列出還原權限', () => {
    const missing = Object.values<unknown>(schema)
      .filter((table): table is PgTable => is(table, PgTable))
      .flatMap((table) => {
        const { foreignKeys, name } = getTableConfig(table);
        return foreignKeys
          .filter(
            (foreignKey) =>
              foreignKey.onDelete === 'cascade' &&
              RESTORE_PERMISSIONS[
                getTableName(foreignKey.reference().foreignTable)
              ] &&
              !RESTORE_PERMISSIONS[name],
          )
          .map(
            (foreignKey) =>
              `${name} -> ${getTableName(foreignKey.reference().foreignTable)}`,
          );
      });

    expect(missing).toEqual([]);
  });
});
