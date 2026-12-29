import { Inject, Injectable, Logger } from '@nestjs/common';

import { and, asc, eq, gte, inArray, isNull, lt, lte, or } from 'drizzle-orm';

import { DAY_MS, platformDateString } from '../common/constants/timezone.js';
import { findStoreMembers } from '../common/utils/users.js';
import { supplier, supplierBill } from '../db/schema/inventory.js';
import { member } from '../db/schema/organizations.js';
import { DRIZZLE, type DrizzleDB } from '../drizzle/drizzle.module.js';
import { MailsService } from '../mails/mails.service.js';

import { SUPPLIER_BILL_REMINDER_DAYS } from './supplier-billing.js';

const SUPPLIER_BILLS_PAGE = '/inventory/supplier-bills';

@Injectable()
export class SupplierBillNotificationsService {
  private readonly logger = new Logger(SupplierBillNotificationsService.name);

  constructor(
    @Inject(DRIZZLE) private readonly db: DrizzleDB,
    private readonly mails: MailsService,
  ) {}

  async notifyDueDigest(now = new Date()): Promise<number> {
    const today = platformDateString(now);
    const until = platformDateString(
      new Date(now.getTime() + SUPPLIER_BILL_REMINDER_DAYS * DAY_MS),
    );

    const bills = await this.db
      .select({
        id: supplierBill.id,
        organizationId: supplierBill.organizationId,
        supplierName: supplier.name,
        invoiceNumber: supplierBill.invoiceNumber,
        totalAmount: supplierBill.totalAmount,
        dueOn: supplierBill.dueOn,
      })
      .from(supplierBill)
      .innerJoin(supplier, eq(supplier.id, supplierBill.supplierId))
      .where(
        and(
          isNull(supplierBill.paidOn),
          or(
            and(
              lt(supplierBill.dueOn, today),
              isNull(supplierBill.overdueNotifiedAt),
            ),
            and(
              gte(supplierBill.dueOn, today),
              lte(supplierBill.dueOn, until),
              isNull(supplierBill.dueNotifiedAt),
            ),
          ),
        ),
      )
      .orderBy(asc(supplierBill.dueOn), asc(supplierBill.id));
    if (!bills.length) return 0;

    const recipients = await findStoreMembers(
      this.db,
      bills.map(({ organizationId }) => organizationId),
      now,
      inArray(member.role, ['owner', 'admin']),
    );

    let notified = 0;
    const notifiedStores = new Set<string>();
    for (const recipient of recipients) {
      const ofStore = bills
        .filter(
          ({ organizationId }) => organizationId === recipient.organizationId,
        )
        .map(({ dueOn, invoiceNumber, supplierName, totalAmount }) => ({
          dueOn,
          invoiceNumber,
          supplierName,
          totalAmount,
        }));

      try {
        await this.mails.sendSupplierBillDigest({
          recipient,
          organizationName: recipient.storeName,
          currency: recipient.currency,
          path: `${SUPPLIER_BILLS_PAGE}?${new URLSearchParams({ organization: recipient.storeSlug })}`,
          overdue: ofStore.filter(({ dueOn }) => dueOn < today),
          dueSoon: ofStore.filter(({ dueOn }) => dueOn >= today),
        });
        notified += 1;
        notifiedStores.add(recipient.organizationId);
      } catch (error) {
        this.logger.error(error);
      }
    }

    const sent = bills.filter(({ organizationId }) =>
      notifiedStores.has(organizationId),
    );
    const markSent = async (
      ids: string[],
      values: Partial<typeof supplierBill.$inferInsert>,
    ) => {
      if (ids.length)
        await this.db
          .update(supplierBill)
          .set(values)
          .where(inArray(supplierBill.id, ids));
    };
    await markSent(
      sent.filter(({ dueOn }) => dueOn < today).map(({ id }) => id),
      { overdueNotifiedAt: now },
    );
    await markSent(
      sent.filter(({ dueOn }) => dueOn >= today).map(({ id }) => id),
      { dueNotifiedAt: now },
    );

    return notified;
  }
}
