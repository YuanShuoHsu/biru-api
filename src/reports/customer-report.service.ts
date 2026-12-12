import { Injectable } from '@nestjs/common';

import {
  currentPeriod,
  LeaderboardsService,
} from '../leaderboards/leaderboards.service.js';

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
    const rows = await this.leaderboardsService.customerRanking(
      organizationId,
      period,
    );

    return {
      period,
      ...pageReportRows(rows, query, {
        values: ({
          name,
          email,
          spending,
          spendingRank,
          visits,
          visitsRank,
        }) => ({
          name,
          email,
          spending,
          spendingRank,
          visits,
          visitsRank,
        }),
        stringFields: CUSTOMER_REPORT_STRING_FILTER_FIELDS,
        numberFields: CUSTOMER_REPORT_NUMBER_FILTER_FIELDS,
        textFields: CUSTOMER_REPORT_STRING_FILTER_FIELDS,
      }),
    };
  }
}
