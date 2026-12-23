import { Injectable } from '@nestjs/common';

import { roundMoney } from '../common/utils/money.js';

import {
  BreakEvenReportService,
  pricedAtSale,
} from './break-even-report.service.js';
import type { BreakEvenItemRowDto } from './dto/break-even-report.dto.js';
import {
  MENU_ENGINEERING_ENUM_FILTER_FIELDS,
  MENU_ENGINEERING_NUMBER_FILTER_FIELDS,
  MENU_ENGINEERING_STRING_FILTER_FIELDS,
  type MenuEngineeringCategory,
  type MenuEngineeringPointDto,
  type MenuEngineeringReportPageQueryDto,
  type MenuEngineeringReportResponseDto,
  type MenuEngineeringRowDto,
} from './dto/menu-engineering-report.dto.js';
import { pageReportRows } from './report-paging.js';
import { parseReportRange } from './report-range.js';

const POPULARITY_FACTOR = 0.7;

const isClassifiable = <Item extends BreakEvenItemRowDto>(
  item: Item,
): item is Item & { cost: number; grossProfit: number } =>
  item.cost !== null && item.grossProfit !== null && item.quantity > 0;

const categoryOf = (
  unitGrossProfit: number,
  quantity: number,
  marginThreshold: number,
  popularityThreshold: number,
): MenuEngineeringCategory => {
  const profitable = unitGrossProfit >= marginThreshold;
  const popular = quantity >= popularityThreshold;
  if (profitable) return popular ? 'star' : 'puzzle';
  return popular ? 'plowhorse' : 'dog';
};

@Injectable()
export class MenuEngineeringReportService {
  constructor(
    private readonly breakEvenReportService: BreakEvenReportService,
  ) {}

  async getMenuEngineeringReport(
    organizationId: string,
    query: MenuEngineeringReportPageQueryDto,
  ): Promise<MenuEngineeringReportResponseDto> {
    const { since, until } = parseReportRange(query);
    const items = await this.breakEvenReportService.itemsOf(
      organizationId,
      since,
      until,
      pricedAtSale,
    );

    const classifiable = items.filter(isClassifiable);
    const totalQuantity = classifiable.reduce(
      (sum, { quantity }) => sum + quantity,
      0,
    );
    const totalGrossProfit = classifiable.reduce(
      (sum, { grossProfit }) => sum + grossProfit,
      0,
    );
    const marginThreshold = classifiable.length
      ? totalGrossProfit / totalQuantity
      : null;
    const popularityThreshold = classifiable.length
      ? (totalQuantity / classifiable.length) * POPULARITY_FACTOR
      : null;

    const allRows = items.map(
      ({ grossCost: _grossCost, ...item }): MenuEngineeringRowDto => {
        if (
          !isClassifiable(item) ||
          marginThreshold === null ||
          popularityThreshold === null
        )
          return { ...item, unitGrossProfit: null, category: null };

        const unitGrossProfit = item.grossProfit / item.quantity;

        return {
          ...item,
          unitGrossProfit: roundMoney(unitGrossProfit),
          category: categoryOf(
            unitGrossProfit,
            item.quantity,
            marginThreshold,
            popularityThreshold,
          ),
        };
      },
    );

    const points = allRows.flatMap(
      ({
        menuItemId,
        name,
        quantity,
        unitGrossProfit,
        category,
      }): MenuEngineeringPointDto[] =>
        category === null || unitGrossProfit === null
          ? []
          : [{ menuItemId, name, quantity, unitGrossProfit, category }],
    );
    const countOf = (category: MenuEngineeringCategory) =>
      points.filter((point) => point.category === category).length;

    const page = pageReportRows(allRows, query, {
      values: ({
        name,
        category,
        quantity,
        revenue,
        cost,
        grossProfit,
        grossMarginRate,
        unitGrossProfit,
      }) => ({
        name,
        category,
        quantity,
        revenue,
        cost,
        grossProfit,
        grossMarginRate,
        unitGrossProfit,
      }),
      stringFields: MENU_ENGINEERING_STRING_FILTER_FIELDS,
      enumFields: MENU_ENGINEERING_ENUM_FILTER_FIELDS,
      numberFields: MENU_ENGINEERING_NUMBER_FILTER_FIELDS,
      textFields: MENU_ENGINEERING_STRING_FILTER_FIELDS,
    });

    return {
      since: query.since,
      until: query.until,
      marginThreshold:
        marginThreshold === null ? null : roundMoney(marginThreshold),
      popularityThreshold:
        popularityThreshold === null ? null : roundMoney(popularityThreshold),
      counts: {
        star: countOf('star'),
        plowhorse: countOf('plowhorse'),
        puzzle: countOf('puzzle'),
        dog: countOf('dog'),
        unpriced: items.filter(
          ({ cost, quantity }) => cost === null && quantity !== 0,
        ).length,
      },
      points,
      ...page,
    };
  }
}
