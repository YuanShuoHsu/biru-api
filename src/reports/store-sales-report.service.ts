import { Inject, Injectable } from '@nestjs/common';

import { and, asc, eq } from 'drizzle-orm';

import { isAuthorized } from '../auth/permissions.js';
import { roundMoney } from '../common/utils/money.js';
import { getOrganizationCurrency } from '../common/utils/organizations.js';
import { member, organization } from '../db/schema/organizations.js';
import { DRIZZLE, type DrizzleDB } from '../drizzle/drizzle.module.js';

import type { SalesReportQueryDto } from './dto/sales-report.dto.js';
import type {
  StoreSalesReportResponseDto,
  StoreSalesSummaryDto,
} from './dto/store-sales-report.dto.js';
import { parseReportRange } from './report-range.js';
import {
  SalesReportService,
  type StoreSalesRow,
  byGroup,
  isItemGroupBy,
  sumRows,
} from './sales-report.service.js';

const STORE_COLUMNS = {
  id: organization.id,
  name: organization.name,
  slug: organization.slug,
  closedAt: organization.closedAt,
  comingSoon: organization.comingSoon,
};

export type RevenueStore = Pick<
  typeof organization.$inferSelect,
  keyof typeof STORE_COLUMNS
>;

const groupRows = <Key extends 'key' | 'organizationId'>(
  rows: StoreSalesRow[],
  field: Key,
) => {
  const groups = new Map<string, StoreSalesRow[]>();
  for (const row of rows) {
    const group = groups.get(row[field]);
    if (group) group.push(row);
    else groups.set(row[field], [row]);
  }
  return groups;
};

const pickAmounts = ({
  orders,
  revenue,
  discount,
  refunded,
  net,
  quantity,
  refundedQuantity,
}: StoreSalesRow) => ({
  orders,
  revenue,
  discount,
  refunded,
  net,
  quantity,
  refundedQuantity,
});

const sumBy = (rows: StoreSalesRow[], field: 'quantity' | 'refundedQuantity') =>
  rows.reduce((sum, row) => sum + (row[field] ?? 0), 0);

@Injectable()
export class StoreSalesReportService {
  constructor(
    @Inject(DRIZZLE) private readonly db: DrizzleDB,
    private readonly salesReportService: SalesReportService,
  ) {}

  // 報表有跨店合計，只比較和 organizationId 同幣別的門市
  async findRevenueStores(
    viewer: { id: string; isPlatformAdmin: boolean },
    organizationId: string,
  ): Promise<RevenueStore[]> {
    const inSameCurrency = eq(
      organization.currency,
      await getOrganizationCurrency(this.db, organizationId),
    );
    if (viewer.isPlatformAdmin)
      return this.db
        .select(STORE_COLUMNS)
        .from(organization)
        .where(inSameCurrency)
        .orderBy(asc(organization.createdAt));

    const memberships = await this.db
      .select({ role: member.role, store: STORE_COLUMNS })
      .from(member)
      .innerJoin(organization, eq(organization.id, member.organizationId))
      .where(and(eq(member.userId, viewer.id), inSameCurrency))
      .orderBy(asc(organization.createdAt));

    return memberships
      .filter(({ role }) => isAuthorized(role, { revenue: ['read'] }))
      .map(({ store }) => store);
  }

  async getStoreSalesReport(
    viewableStores: RevenueStore[],
    query: SalesReportQueryDto,
  ): Promise<StoreSalesReportResponseDto> {
    const { groupBy } = query;
    const { since, until } = parseReportRange(query);
    const storeIds = viewableStores.map(({ id }) => id);

    const days = this.salesReportService.storeOrderRows(
      storeIds,
      since,
      until,
      'day',
    );
    const [dayRows, groupedRows] = await Promise.all([
      days,
      isItemGroupBy(groupBy)
        ? this.salesReportService.storeItemRows(
            storeIds,
            since,
            until,
            groupBy === 'menuItem' ? 'catalogItem' : groupBy,
          )
        : groupBy === 'day'
          ? days
          : this.salesReportService.storeOrderRows(
              storeIds,
              since,
              until,
              groupBy,
            ),
    ]);

    const totals = sumRows(dayRows);
    const daysByStore = groupRows(dayRows, 'organizationId');
    const stores = viewableStores
      .filter(
        ({ id, closedAt, comingSoon }) =>
          daysByStore.has(id) || (!closedAt && !comingSoon),
      )
      .map(({ id, name, slug, closedAt }): StoreSalesSummaryDto => {
        const rows = daysByStore.get(id) ?? [];
        const sales = sumRows(rows);
        const salesDays = rows.filter(({ orders }) => orders > 0).length;

        return {
          id,
          name,
          slug,
          closedAt,
          ...sales,
          salesDays,
          averageOrderValue: sales.orders
            ? roundMoney(sales.revenue / sales.orders)
            : null,
          dailyNet: salesDays ? roundMoney(sales.net / salesDays) : null,
          netShare: totals.net > 0 ? sales.net / totals.net : null,
        };
      })
      .sort((a, b) => b.net - a.net);

    const rows = [...groupRows(groupedRows, 'key')]
      .map(([key, cells]) => ({ key, cells, totals: sumRows(cells) }))
      .sort((a, b) =>
        byGroup(groupBy)(
          { key: a.key, revenue: a.totals.revenue },
          { key: b.key, revenue: b.totals.revenue },
        ),
      )
      .map(({ key, cells, totals }) => ({
        key,
        name: cells.find(({ name }) => name)?.name,
        stores: cells.map((cell) => ({
          organizationId: cell.organizationId,
          ...pickAmounts(cell),
        })),
        totals: {
          ...totals,
          ...(isItemGroupBy(groupBy) && {
            quantity: sumBy(cells, 'quantity'),
            refundedQuantity: sumBy(cells, 'refundedQuantity'),
          }),
        },
      }));

    return { groupBy, stores, rows, totals };
  }
}
