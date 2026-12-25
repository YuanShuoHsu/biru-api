import { eq } from 'drizzle-orm';

import { order } from '../db/schema/orders.js';
import type {
  PrepaidTicket,
  PrepaidTicketStatus,
} from '../db/schema/prepaid-plans.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';
import type { EcpayTicketService } from '../ecpay/services/ecpay-ticket.service.js';

export const findTicketStatus = async (
  db: Pick<DrizzleDB, 'select'>,
  ecpayTicketService: Pick<EcpayTicketService, 'findOrder'>,
  { id, orderId, ticketNo }: PrepaidTicket,
): Promise<PrepaidTicketStatus> => {
  const [purchase] = await db
    .select({ merchantTradeNo: order.merchantTradeNo })
    .from(order)
    .where(eq(order.id, orderId));
  if (!purchase?.merchantTradeNo)
    throw new Error(`Prepaid order ${orderId} has no merchant trade number`);

  const { tickets } = await ecpayTicketService.findOrder(
    purchase.merchantTradeNo,
  );
  const found = tickets.find((ticket) => ticket.ticketNo === ticketNo);
  if (!found) throw new Error(`Prepaid ticket ${id} was not found at ECPay`);

  return found.status;
};
