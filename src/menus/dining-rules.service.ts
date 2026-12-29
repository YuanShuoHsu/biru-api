import { Inject, Injectable } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';

import { eq } from 'drizzle-orm';

import { hasLocalizedText } from '../common/utils/localized-text.js';
import {
  DINING_RULES_ID,
  diningRules,
  type DiningRules,
} from '../db/schema/menus.js';
import type { DrizzleDB } from '../drizzle/drizzle.module.js';
import { DRIZZLE } from '../drizzle/drizzle.module.js';
import {
  MENU_UPDATED_EVENT,
  type MenuUpdatedEvent,
} from '../events/menu-updated.event.js';

import { findBrandDiningRules } from './dining-rules.js';
import type { UpdateDiningRulesDto } from './dto/dining-rules.dto.js';
import { notFoundError } from './menu-errors.js';

@Injectable()
export class DiningRulesService {
  constructor(
    @Inject(DRIZZLE) private readonly db: DrizzleDB,
    private readonly eventEmitter: EventEmitter2,
  ) {}

  async find(): Promise<DiningRules> {
    const found = await findBrandDiningRules(this.db);
    if (!found) throw notFoundError('diningRulesMissing');

    return found;
  }

  async update(dto: UpdateDiningRulesDto): Promise<DiningRules> {
    const [updated] = await this.db
      .update(diningRules)
      .set({ ...dto, updatedAt: new Date() })
      .where(eq(diningRules.id, DINING_RULES_ID))
      .returning();
    if (!updated) throw notFoundError('diningRulesMissing');

    const menus = await this.db.query.menu.findMany({
      columns: {
        description: true,
        organizationId: true,
      },
    });
    for (const { description, organizationId } of menus)
      if (!hasLocalizedText(description))
        this.eventEmitter.emit(MENU_UPDATED_EVENT, {
          organizationId,
        } satisfies MenuUpdatedEvent);

    return updated;
  }
}
