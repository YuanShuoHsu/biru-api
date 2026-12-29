import { Inject, Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';

import { and, asc, eq, inArray, isNull, or, sql, type SQL } from 'drizzle-orm';

import { reorderSortOrders } from '../common/utils/sort-order.js';
import {
  checklistStoreSetting,
  checklistTemplate,
  checklistTemplateItem,
} from '../db/schema/checklists.js';
import { DRIZZLE, type DrizzleDB } from '../drizzle/drizzle.module.js';

import {
  badRequestError,
  conflictError,
  notFoundError,
} from './checklist-errors.js';
import type {
  ChecklistTemplateDto,
  ChecklistTemplateItemInputDto,
  CreateChecklistTemplateDto,
  UpdateChecklistTemplateDto,
  UpdateStoreChecklistTemplateDto,
} from './dto/checklist-template.dto.js';

type TemplateRow = typeof checklistTemplate.$inferSelect & {
  items: Omit<typeof checklistTemplateItem.$inferSelect, 'templateId'>[];
};

@Injectable()
export class ChecklistTemplatesService {
  constructor(@Inject(DRIZZLE) private readonly db: DrizzleDB) {}

  async findBrand(): Promise<ChecklistTemplateDto[]> {
    const templates = await this.selectTemplates(
      isNull(checklistTemplate.organizationId),
    );

    return templates.map((template) => this.toDto(template));
  }

  async findForStore(organizationId: string): Promise<ChecklistTemplateDto[]> {
    const [templates, settings] = await Promise.all([
      this.selectTemplates(
        or(
          eq(checklistTemplate.organizationId, organizationId),
          and(
            isNull(checklistTemplate.organizationId),
            eq(checklistTemplate.enabled, true),
          ),
        ),
      ),
      this.db
        .select()
        .from(checklistStoreSetting)
        .where(eq(checklistStoreSetting.organizationId, organizationId)),
    ]);
    const isBrand = (template: TemplateRow) => template.organizationId === null;

    return [
      ...templates.filter(isBrand),
      ...templates.filter((template) => !isBrand(template)),
    ].map((template) =>
      this.toDto(
        template,
        organizationId,
        settings.find(({ templateId }) => templateId === template.id),
      ),
    );
  }

  async findInUse(organizationId: string): Promise<ChecklistTemplateDto[]> {
    return (await this.findForStore(organizationId))
      .filter(({ enabled }) => enabled)
      .map(({ items, ...template }) => ({
        ...template,
        items: items.filter(({ excluded }) => !excluded),
      }))
      .filter(({ items }) => items.length);
  }

  async create(
    organizationId: string | null,
    { items, ...dto }: CreateChecklistTemplateDto,
  ): Promise<ChecklistTemplateDto> {
    const rows = this.itemRows(items);
    const id = randomUUID();

    await this.db.transaction(async (tx) => {
      await tx.insert(checklistTemplate).values({
        ...dto,
        id,
        organizationId,
        sortOrder: this.nextSortOrder(organizationId),
      });
      await this.syncItems(tx, id, null, rows);
    });

    return this.findOne(organizationId, id);
  }

  async update(
    organizationId: string | null,
    id: string,
    { expectedUpdatedAt, items, ...dto }: UpdateChecklistTemplateDto,
  ): Promise<ChecklistTemplateDto> {
    const rows = items && this.itemRows(items);

    await this.db.transaction(async (tx) => {
      const [existing] = await tx
        .select({ updatedAt: checklistTemplate.updatedAt })
        .from(checklistTemplate)
        .where(this.ownTemplate(organizationId, id))
        .for('update');
      if (!existing) throw notFoundError('checklistTemplateNotFound');
      if (
        expectedUpdatedAt !== undefined &&
        existing.updatedAt.getTime() !== Date.parse(expectedUpdatedAt)
      )
        throw conflictError('checklistTemplateModified');

      await tx
        .update(checklistTemplate)
        .set({ ...dto, updatedAt: new Date() })
        .where(eq(checklistTemplate.id, id));

      if (rows) await this.syncItems(tx, id, null, rows);
    });

    return this.findOne(organizationId, id);
  }

  async remove(organizationId: string | null, id: string): Promise<void> {
    const deleted = await this.db
      .delete(checklistTemplate)
      .where(this.ownTemplate(organizationId, id))
      .returning({ id: checklistTemplate.id });
    if (!deleted.length) throw notFoundError('checklistTemplateNotFound');
  }

  async updateForStore(
    organizationId: string,
    templateId: string,
    {
      enabled,
      excludedItemIds,
      expectedStoreUpdatedAt,
      items,
    }: UpdateStoreChecklistTemplateDto,
  ): Promise<ChecklistTemplateDto> {
    const rows = this.itemRows(items);

    await this.db.transaction(async (tx) => {
      const [template] = await tx
        .select({ id: checklistTemplate.id })
        .from(checklistTemplate)
        .where(
          and(
            this.ownTemplate(null, templateId),
            eq(checklistTemplate.enabled, true),
          ),
        )
        .for('key share');
      if (!template) throw notFoundError('checklistTemplateNotFound');

      const setting = { enabled, excludedItemIds, updatedAt: new Date() };
      const [created] = await tx
        .insert(checklistStoreSetting)
        .values({ ...setting, id: randomUUID(), organizationId, templateId })
        .onConflictDoNothing()
        .returning({ id: checklistStoreSetting.id });
      const storeSetting = and(
        eq(checklistStoreSetting.organizationId, organizationId),
        eq(checklistStoreSetting.templateId, templateId),
      );
      const [current] = created
        ? []
        : await tx
            .select({ updatedAt: checklistStoreSetting.updatedAt })
            .from(checklistStoreSetting)
            .where(storeSetting)
            .for('update');
      if (
        (current?.updatedAt.getTime() ?? null) !==
        (expectedStoreUpdatedAt && Date.parse(expectedStoreUpdatedAt))
      )
        throw conflictError('checklistTemplateModified');

      if (current)
        await tx.update(checklistStoreSetting).set(setting).where(storeSetting);
      await this.syncItems(tx, templateId, organizationId, rows);
    });

    const updated = (await this.findForStore(organizationId)).find(
      ({ id }) => id === templateId,
    );
    if (!updated) throw notFoundError('checklistTemplateNotFound');

    return updated;
  }

  async reorder(organizationId: string | null, ids: string[]): Promise<void> {
    await reorderSortOrders(
      this.db,
      checklistTemplate,
      ids,
      this.ownedBy(organizationId),
    );
  }

  private async findOne(
    organizationId: string | null,
    id: string,
  ): Promise<ChecklistTemplateDto> {
    const [found] = await this.selectTemplates(
      this.ownTemplate(organizationId, id),
    );
    if (!found) throw notFoundError('checklistTemplateNotFound');

    return this.toDto(found);
  }

  private selectTemplates(where: SQL | undefined) {
    return this.db.query.checklistTemplate.findMany({
      where,
      orderBy: [asc(checklistTemplate.sortOrder), asc(checklistTemplate.id)],
      with: {
        items: {
          columns: { templateId: false },
          orderBy: asc(checklistTemplateItem.sortOrder),
        },
      },
    });
  }

  private toDto(
    { items, ...template }: TemplateRow,
    organizationId?: string,
    setting?: typeof checklistStoreSetting.$inferSelect,
  ): ChecklistTemplateDto {
    const itemsOf = (owner: string | null) =>
      items
        .filter((item) => item.organizationId === owner)
        .map(({ organizationId: itemOwner, ...item }) => ({
          ...item,
          isStoreItem: itemOwner !== null,
          excluded: setting?.excludedItemIds.includes(item.id) ?? false,
        }));

    return {
      ...template,
      enabled: template.enabled && (setting?.enabled ?? true),
      items: [
        ...itemsOf(null),
        ...(organizationId ? itemsOf(organizationId) : []),
      ],
      storeUpdatedAt: setting?.updatedAt ?? null,
    };
  }

  private nextSortOrder(organizationId: string | null) {
    return sql<number>`(select coalesce(max(${checklistTemplate.sortOrder}) + 1, 0) from ${checklistTemplate} where ${this.ownedBy(organizationId)})`;
  }

  private ownedBy(organizationId: string | null) {
    return organizationId === null
      ? isNull(checklistTemplate.organizationId)
      : eq(checklistTemplate.organizationId, organizationId);
  }

  private ownTemplate(organizationId: string | null, id: string) {
    return and(this.ownedBy(organizationId), eq(checklistTemplate.id, id));
  }

  private itemRows(items: ChecklistTemplateItemInputDto[]) {
    return items.map(({ id, label, type, unit, minValue, maxValue }, index) => {
      const isNumber = type === 'number';
      const min = isNumber ? (minValue ?? null) : null;
      const max = isNumber ? (maxValue ?? null) : null;
      if (min !== null && max !== null && min > max)
        throw badRequestError('checklistItemInvalidRange');

      return {
        id,
        label,
        type,
        unit: (isNumber && unit) || null,
        minValue: min,
        maxValue: max,
        sortOrder: index,
      };
    });
  }

  private async syncItems(
    tx: Pick<DrizzleDB, 'delete' | 'insert' | 'select' | 'update'>,
    templateId: string,
    organizationId: string | null,
    rows: ReturnType<ChecklistTemplatesService['itemRows']>,
  ): Promise<void> {
    const existing = await tx
      .select({ id: checklistTemplateItem.id })
      .from(checklistTemplateItem)
      .where(
        and(
          eq(checklistTemplateItem.templateId, templateId),
          organizationId === null
            ? isNull(checklistTemplateItem.organizationId)
            : eq(checklistTemplateItem.organizationId, organizationId),
        ),
      );
    const removed = new Set(existing.map(({ id }) => id));

    for (const { id } of rows)
      if (id && !removed.delete(id))
        throw notFoundError('checklistItemNotFound');

    if (removed.size)
      await tx
        .delete(checklistTemplateItem)
        .where(inArray(checklistTemplateItem.id, [...removed]));

    for (const { id, ...row } of rows)
      if (id)
        await tx
          .update(checklistTemplateItem)
          .set(row)
          .where(eq(checklistTemplateItem.id, id));

    const added = rows.filter(({ id }) => !id);
    if (added.length)
      await tx.insert(checklistTemplateItem).values(
        added.map((row) => ({
          ...row,
          id: randomUUID(),
          organizationId,
          templateId,
        })),
      );
  }
}
