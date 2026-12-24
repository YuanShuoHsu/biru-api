import { and, asc, eq, inArray, lt } from 'drizzle-orm';

import type { manualPrintJob } from '../db/schema/manual-prints.js';
import type { orderDetailPrintJob } from '../db/schema/order-detail-prints.js';
import type { qrCardPrintJob } from '../db/schema/qr-card-prints.js';
import type { reservationPrintJob } from '../db/schema/reservations.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';

import {
  NOT_STARTED_ERROR_CODES,
  type PrintResult,
} from './server-direct-print.js';

type PrintJobTable =
  | typeof manualPrintJob
  | typeof orderDetailPrintJob
  | typeof qrCardPrintJob
  | typeof reservationPrintJob;

/** 把排隊中的工作記為送出並回傳 id，先排的先送；排隊超過期限的取消 */
export const claimPrintJobs = async (
  db: DrizzleDB,
  table: PrintJobTable,
  organizationId: string,
  { expiresMs, limit }: { expiresMs: number; limit: number },
): Promise<string[]> => {
  const now = new Date();

  // 印表機回報完上一批才會再來拉，上一批還在 sent 就等不到結果了
  await db
    .update(table)
    .set({ status: 'unknown' })
    .where(
      and(eq(table.organizationId, organizationId), eq(table.status, 'sent')),
    );
  await db
    .update(table)
    .set({ finishedAt: now, status: 'cancelled' })
    .where(
      and(
        eq(table.organizationId, organizationId),
        eq(table.status, 'queued'),
        lt(table.createdAt, new Date(now.getTime() - expiresMs)),
      ),
    );

  const claimed = await db
    .update(table)
    .set({ errorCode: null, sentAt: now, status: 'sent' })
    .where(
      and(
        inArray(
          table.id,
          db
            .select({ id: table.id })
            .from(table)
            .where(
              and(
                eq(table.organizationId, organizationId),
                eq(table.status, 'queued'),
              ),
            )
            .orderBy(asc(table.createdAt), asc(table.id))
            .limit(limit),
        ),
        eq(table.status, 'queued'),
      ),
    )
    .returning({ id: table.id });

  return claimed.map(({ id }) => id);
};

/** 記下印表機回報的結果，回傳不屬於這張表的 */
export const reportPrintJobs = async (
  db: DrizzleDB,
  table: PrintJobTable,
  organizationId: string,
  results: PrintResult[],
): Promise<PrintResult[]> => {
  const unhandled: PrintResult[] = [];

  for (const result of results) {
    const { code, printJobId, success } = result;

    const updated = await db
      .update(table)
      .set(
        success
          ? { errorCode: null, finishedAt: new Date(), status: 'printed' }
          : NOT_STARTED_ERROR_CODES.has(code)
            ? { errorCode: code, sentAt: null, status: 'queued' }
            : { errorCode: code || null, status: 'unknown' },
      )
      .where(
        and(
          eq(table.id, printJobId),
          eq(table.organizationId, organizationId),
          inArray(
            table.status,
            // 結果不明的不能退回佇列，同一張可能已有另一張在途
            success ? ['sent', 'unknown'] : ['sent'],
          ),
        ),
      )
      .returning({ id: table.id });

    if (!updated.length) unhandled.push(result);
  }

  return unhandled;
};
