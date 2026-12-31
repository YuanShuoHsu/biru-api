import { Inject, Injectable, Logger } from '@nestjs/common';

import { and, asc, count, desc, eq, sql } from 'drizzle-orm';

import { BRAND_CURRENCY } from '../../common/constants/currency-rules.js';
import { notBanned } from '../../common/utils/users.js';
import { order } from '../../db/schema/orders.js';
import { prepaidPurchase } from '../../db/schema/prepaid-plans.js';
import { refund } from '../../db/schema/refunds.js';
import { user } from '../../db/schema/users.js';
import { DRIZZLE, type DrizzleDB } from '../../drizzle/drizzle.module.js';
import { MailsService } from '../../mails/mails.service.js';

import {
  countSelfRefundsToday,
  isSelfRefundToday,
  type SelfRefundKind,
} from '../self-refunds.js';

const ALERT_SELF_REFUNDS_PER_DAY = 10;

@Injectable()
export class SelfRefundAlertService {
  private readonly logger = new Logger(SelfRefundAlertService.name);

  constructor(
    @Inject(DRIZZLE) private readonly db: DrizzleDB,
    private readonly mails: MailsService,
  ) {}

  // 在建立退款的 transaction 裡算次數，同時退款才不會跳過通知的那一次
  async isAlertRefund(
    tx: Pick<DrizzleDB, 'execute' | 'select'>,
    kind: SelfRefundKind,
  ): Promise<boolean> {
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtextextended(${`${kind}_self_refund`}, 0))`,
    );

    return (
      (await countSelfRefundsToday(tx, kind)) === ALERT_SELF_REFUNDS_PER_DAY - 1
    );
  }

  async alert(kind: SelfRefundKind): Promise<void> {
    const name = sql<string>`coalesce(${user.name}, ${order.customer} ->> 'name', '')`;
    const contact = sql<string>`coalesce(${user.email}, ${order.customer} ->> 'email', ${order.customer} ->> 'telephone', '')`;

    try {
      const customers = await this.db
        .select({
          amount: sql<number>`SUM(${refund.amount})`.mapWith(Number),
          contact,
          name: sql<string>`max(${name})`,
          refunds: count(),
        })
        .from(refund)
        .innerJoin(order, eq(order.id, refund.orderId))
        .leftJoin(prepaidPurchase, eq(prepaidPurchase.orderId, order.id))
        .leftJoin(user, eq(user.id, order.userId))
        .where(isSelfRefundToday(kind))
        .groupBy(contact)
        .orderBy(desc(count()), asc(contact));
      const total = customers.reduce((sum, { refunds }) => sum + refunds, 0);

      const admins = await this.db
        .select({ email: user.email, lang: user.lang })
        .from(user)
        .where(and(eq(user.role, 'admin'), notBanned(new Date())));
      for (const recipient of admins)
        try {
          await this.mails.sendSelfRefundAlert({
            currency: BRAND_CURRENCY,
            customers,
            kind,
            recipient,
            total,
          });
        } catch (error) {
          this.logger.error(error);
        }
    } catch (error) {
      this.logger.error('寄送自行退款次數通知失敗', error);
    }
  }
}
