import { pgTable, text } from 'drizzle-orm/pg-core';

// 最後一次成功抓到的財政部捐贈碼清單：電子發票平台維護或擋連線時，重新部署也還有清單可用
export const donateCode = pgTable('donate_code', {
  code: text('code').primaryKey(),
  name: text('name').notNull(),
  shortName: text('short_name'),
}).enableRLS();
