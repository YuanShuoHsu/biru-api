import { Injectable } from '@nestjs/common';

import { currentPeriod } from '../leaderboards/leaderboard-ranking.js';
import { LeaderboardsService } from '../leaderboards/leaderboards.service.js';

import {
  CUSTOMER_REPORT_NUMBER_FILTER_FIELDS,
  CUSTOMER_REPORT_STRING_FILTER_FIELDS,
  type CustomerReportPageQueryDto,
  type CustomerReportResponseDto,
} from './dto/customer-report.dto.js';
import { pageReportRows } from './report-paging.js';

@Injectable()
export class CustomerReportService {
  constructor(private readonly leaderboardsService: LeaderboardsService) {}

  async getCustomerReport(
    organizationId: string | undefined,
    { period = currentPeriod(), ...query }: CustomerReportPageQueryDto,
  ): Promise<CustomerReportResponseDto> {
    const sellerId = organizationId ?? null;
    const [rows, currency] = await Promise.all([
      this.leaderboardsService.customerRanking(sellerId, period),
      this.leaderboardsService.spendingCurrencyOf(sellerId),
    ]);

    return {
      period,
      currency,
      ...pageReportRows(rows, query, {
        values: ({
          name,
          email,
          spending,
          spendingRank,
          visits,
          visitsRank,
          serial,
        }) => ({
          name,
          email,
          spending,
          spendingRank,
          visits,
          visitsRank,
          serial,
        }),
        stringFields: CUSTOMER_REPORT_STRING_FILTER_FIELDS,
        numberFields: CUSTOMER_REPORT_NUMBER_FILTER_FIELDS,
        textFields: CUSTOMER_REPORT_STRING_FILTER_FIELDS,
      }),
    };
  }
}
