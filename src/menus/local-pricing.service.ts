import { Inject, Injectable } from '@nestjs/common';
import { and, asc, eq } from 'drizzle-orm';

import {
  menu,
  modifier,
  offer,
  type PriceSpecification,
} from '../db/schema/menus.js';
import { organization } from '../db/schema/organizations.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';
import { DRIZZLE } from '../drizzle/drizzle.module.js';

import type { CreateOfferDto } from './dto/create-offer.dto.js';
import { forbiddenError } from './menu-errors.js';

type OfferPricing = Partial<Pick<CreateOfferDto, 'priceSpecification'>> & {
  price?: string | null;
};

type CurrentOfferPricing = {
  price: string | null;
  priceSpecification: PriceSpecification | null;
};

const sameAmount = (
  a: string | null | undefined,
  b: string | null | undefined,
) => Number(a ?? 0) === Number(b ?? 0);

// 門市售價與選項加價的 null 代表跟隨品牌，和 0 不同
const samePrice = (
  a: string | null | undefined,
  b: string | null | undefined,
) => (a == null || b == null ? a == null && b == null : sameAmount(a, b));

const sameSpecification = (
  a: OfferPricing['priceSpecification'],
  b: PriceSpecification | null | undefined,
) =>
  a && b
    ? sameAmount(a.price, b.price) &&
      (a.validFrom ?? null) === (b.validFrom ?? null) &&
      (a.validThrough ?? null) === (b.validThrough ?? null)
    : !a && !b;

export const offerPricingChanged = (
  next: OfferPricing | undefined,
  current: CurrentOfferPricing | undefined,
): boolean =>
  !!next &&
  ((next.price !== undefined && !samePrice(next.price, current?.price)) ||
    (next.priceSpecification !== undefined &&
      !sameSpecification(
        next.priceSpecification,
        current?.priceSpecification,
      )));

@Injectable()
export class LocalPricingService {
  constructor(@Inject(DRIZZLE) private readonly db: DrizzleDB) {}

  async assertOfferPricing(
    organizationId: string,
    platformAdmin: boolean,
    next: OfferPricing | undefined,
    current: { offerId: string } | { menuItemId: string } | null,
  ): Promise<void> {
    if (
      platformAdmin ||
      (next?.price === undefined && next?.priceSpecification === undefined)
    )
      return;
    if (await this.allowsLocalPricing(organizationId)) return;

    const [row] = current
      ? await this.db
          .select({
            price: offer.price,
            priceSpecification: offer.priceSpecification,
          })
          .from(offer)
          .where(
            'offerId' in current
              ? eq(offer.id, current.offerId)
              : eq(offer.menuItemId, current.menuItemId),
          )
          .orderBy(asc(offer.createdAt), asc(offer.id))
          .limit(1)
      : [];
    if (offerPricingChanged(next, row)) throw forbiddenError('priceSetByBrand');
  }

  async assertModifierPricing(
    organizationId: string,
    platformAdmin: boolean,
    priceAdjustment: string | null | undefined,
    catalogModifierId: string,
  ): Promise<void> {
    if (platformAdmin || priceAdjustment === undefined) return;

    const [row] = await this.db
      .select({ priceAdjustment: modifier.priceAdjustment })
      .from(modifier)
      .innerJoin(menu, eq(menu.id, modifier.menuId))
      .where(
        and(
          eq(menu.organizationId, organizationId),
          eq(modifier.catalogModifierId, catalogModifierId),
        ),
      );
    if (samePrice(priceAdjustment, row?.priceAdjustment)) return;
    if (await this.allowsLocalPricing(organizationId)) return;

    throw forbiddenError('priceSetByBrand');
  }

  private async allowsLocalPricing(organizationId: string): Promise<boolean> {
    const [row] = await this.db
      .select({ allowLocalPricing: organization.allowLocalPricing })
      .from(organization)
      .where(eq(organization.id, organizationId));

    return row?.allowLocalPricing ?? false;
  }
}
