import { Inject, Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';

import {
  and,
  asc,
  count,
  desc,
  eq,
  exists,
  gte,
  inArray,
  isNotNull,
  isNull,
  lte,
  notExists,
  sql,
  type SQL,
} from 'drizzle-orm';

import { organizationReadOnlyError } from '../common/utils/organization-closure.js';
import {
  checklistRun,
  checklistRunItem,
  checklistTemplate,
  checklistTemplateItem,
  type ChecklistItemSnapshot,
} from '../db/schema/checklists.js';
import { organization } from '../db/schema/organizations.js';
import { DRIZZLE, type DrizzleDB } from '../drizzle/drizzle.module.js';
import { loadBusinessDay } from '../inventory/offer-daily-limit.js';

import {
  badRequestError,
  conflictError,
  notFoundError,
} from './checklist-errors.js';
import { ChecklistTemplatesService } from './checklist-templates.service.js';
import type {
  ChecklistRunDto,
  ChecklistRunExportQueryDto,
  ChecklistRunListResponseDto,
  ChecklistRunQueryDto,
  FillChecklistItemDto,
} from './dto/checklist-run.dto.js';
import type { ChecklistTemplateDto } from './dto/checklist-template.dto.js';

export const CHECKLIST_RUN_EXPORT_MAX_ROWS = 10_000;

type RunRow = Pick<
  typeof checklistRun.$inferSelect,
  'templateId' | 'businessDate' | 'templateSnapshot'
> & { id: string | null; startedAt: Date | null; completedAt: Date | null };

type RunItemRow = typeof checklistRunItem.$inferSelect;

export const snapshotOf = ({
  name,
  timing,
  items,
}: Pick<ChecklistTemplateDto, 'name' | 'timing' | 'items'>) => ({
  name,
  timing,
  items: items.map(({ id, label, type, unit, minValue, maxValue }) => ({
    id,
    label,
    type,
    unit,
    minValue,
    maxValue,
  })),
});

export const isFilled = ({
  checked,
  value,
}: Pick<RunItemRow, 'checked' | 'value'>) => checked === true || value !== null;

@Injectable()
export class ChecklistRunsService {
  constructor(
    @Inject(DRIZZLE) private readonly db: DrizzleDB,
    private readonly templatesService: ChecklistTemplatesService,
  ) {}

  private async businessDate(organizationId: string): Promise<string> {
    const now = Date.now();

    return (await loadBusinessDay(this.db, organizationId, now)).of(now);
  }

  async today(organizationId: string): Promise<ChecklistRunDto[]> {
    const [businessDate, allTemplates] = await Promise.all([
      this.businessDate(organizationId),
      this.templatesService.findAllWithDefaults(organizationId),
    ]);
    const templates = allTemplates.filter(({ enabled }) => enabled);
    const runs = templates.length
      ? await this.db
          .select()
          .from(checklistRun)
          .where(
            and(
              eq(checklistRun.organizationId, organizationId),
              eq(checklistRun.businessDate, businessDate),
              isNotNull(checklistRun.startedAt),
              inArray(
                checklistRun.templateId,
                templates.map(({ id }) => id),
              ),
            ),
          )
      : [];

    return this.withItems(
      templates.map(
        (template) =>
          runs.find(({ templateId }) => templateId === template.id) ?? {
            id: null,
            templateId: template.id,
            businessDate,
            templateSnapshot: snapshotOf(template),
            startedAt: null,
            completedAt: null,
          },
      ),
    );
  }

  async fill(
    organizationId: string,
    templateId: string,
    itemId: string,
    dto: FillChecklistItemDto,
    user: { id: string; name: string; email: string },
  ): Promise<ChecklistRunDto> {
    const businessDate = await this.businessDate(organizationId);
    if (dto.businessDate !== undefined && dto.businessDate !== businessDate)
      throw conflictError('checklistBusinessDateChanged');

    const run = await this.db.transaction(async (tx) => {
      const org = await tx.query.organization.findFirst({
        where: eq(organization.id, organizationId),
        columns: { closedAt: true },
      });
      if (org?.closedAt) throw organizationReadOnlyError();

      const template = await tx.query.checklistTemplate.findFirst({
        where: and(
          eq(checklistTemplate.organizationId, organizationId),
          eq(checklistTemplate.id, templateId),
          eq(checklistTemplate.enabled, true),
        ),
        with: { items: { orderBy: asc(checklistTemplateItem.sortOrder) } },
      });
      if (!template) throw notFoundError('checklistTemplateNotFound');

      const runKey = and(
        eq(checklistRun.organizationId, organizationId),
        eq(checklistRun.templateId, templateId),
        eq(checklistRun.businessDate, businessDate),
      );
      const started = {
        startedAt: new Date(),
        templateSnapshot: snapshotOf(template),
      };
      await tx
        .insert(checklistRun)
        .values({
          ...started,
          id: randomUUID(),
          organizationId,
          templateId,
          businessDate,
        })
        .onConflictDoUpdate({
          target: [
            checklistRun.organizationId,
            checklistRun.templateId,
            checklistRun.businessDate,
          ],
          set: started,
          setWhere: isNull(checklistRun.startedAt),
        });
      const [locked] = await tx
        .select()
        .from(checklistRun)
        .where(runKey)
        .for('update');

      const item = locked.templateSnapshot.items.find(
        ({ id }) => id === itemId,
      );
      if (!item) throw notFoundError('checklistItemNotFound');

      if (item.type === 'number' && dto.previousFilledAt !== undefined) {
        const current = await tx.query.checklistRunItem.findFirst({
          where: and(
            eq(checklistRunItem.runId, locked.id),
            eq(checklistRunItem.itemId, itemId),
          ),
          columns: { filledAt: true },
        });
        const previousFilledAt =
          dto.previousFilledAt && Date.parse(dto.previousFilledAt);
        if ((current?.filledAt.getTime() ?? null) !== previousFilledAt)
          throw conflictError('checklistItemAlreadyFilled');
      }

      const filled = {
        ...this.filledValues(item, dto),
        filledBy: user.id,
        filledByName: user.name,
        filledByEmail: user.email,
        filledAt: new Date(),
      };
      await tx
        .insert(checklistRunItem)
        .values({
          ...filled,
          id: randomUUID(),
          runId: locked.id,
          itemId,
          itemSnapshot: item,
        })
        .onConflictDoUpdate({
          target: [checklistRunItem.runId, checklistRunItem.itemId],
          set: filled,
          // 畫面過期的人重送同一個勾選狀態時，保留實際完成的人與時間
          setWhere:
            item.type === 'check'
              ? sql`(${checklistRunItem.checked}, ${checklistRunItem.actionNote}) is distinct from (${filled.checked}, ${filled.actionNote})`
              : undefined,
        });

      const rows = await tx
        .select({
          itemId: checklistRunItem.itemId,
          checked: checklistRunItem.checked,
          value: checklistRunItem.value,
        })
        .from(checklistRunItem)
        .where(eq(checklistRunItem.runId, locked.id));
      const complete = locked.templateSnapshot.items.every(({ id }) =>
        rows.some((row) => row.itemId === id && isFilled(row)),
      );

      const [updated] = await tx
        .update(checklistRun)
        .set({
          completedAt: complete ? (locked.completedAt ?? new Date()) : null,
        })
        .where(eq(checklistRun.id, locked.id))
        .returning();

      return updated;
    });

    const [result] = await this.withItems([run]);
    return result;
  }

  async findRuns(
    organizationId: string,
    { limit = 10, offset = 0, ...filters }: ChecklistRunQueryDto,
  ): Promise<ChecklistRunListResponseDto> {
    const where = this.runsWhere(organizationId, filters);

    const [runs, [{ total }]] = await Promise.all([
      this.selectRuns(where).limit(limit).offset(offset),
      this.db.select({ total: count() }).from(checklistRun).where(where),
    ]);

    return { data: await this.withItems(runs), total };
  }

  async exportRuns(
    organizationId: string,
    query: ChecklistRunExportQueryDto,
  ): Promise<ChecklistRunDto[]> {
    const where = this.runsWhere(organizationId, query);

    const [{ total }] = await this.db
      .select({
        total: sql<number>`coalesce(sum(jsonb_array_length(${checklistRun.templateSnapshot} -> 'items')), 0)::int`,
      })
      .from(checklistRun)
      .where(where);
    if (total > CHECKLIST_RUN_EXPORT_MAX_ROWS)
      throw badRequestError('checklistExportTooLarge', {
        max: CHECKLIST_RUN_EXPORT_MAX_ROWS.toLocaleString('en'),
      });

    return this.withItems(await this.selectRuns(where));
  }

  private runsWhere(
    organizationId: string,
    { from, to, templateId, completed, outOfRange }: ChecklistRunExportQueryDto,
  ) {
    const outOfRangeItems = this.db
      .select({ id: checklistRunItem.id })
      .from(checklistRunItem)
      .where(
        and(
          eq(checklistRunItem.runId, checklistRun.id),
          eq(checklistRunItem.outOfRange, true),
        ),
      );

    return and(
      eq(checklistRun.organizationId, organizationId),
      from ? gte(checklistRun.businessDate, from) : undefined,
      to ? lte(checklistRun.businessDate, to) : undefined,
      templateId ? eq(checklistRun.templateId, templateId) : undefined,
      completed === undefined
        ? undefined
        : completed
          ? isNotNull(checklistRun.completedAt)
          : isNull(checklistRun.completedAt),
      outOfRange === undefined
        ? undefined
        : outOfRange
          ? exists(outOfRangeItems)
          : notExists(outOfRangeItems),
    );
  }

  private selectRuns(where: SQL | undefined) {
    return this.db
      .select()
      .from(checklistRun)
      .where(where)
      .orderBy(
        desc(checklistRun.businessDate),
        desc(checklistRun.startedAt),
        desc(checklistRun.id),
      );
  }

  private filledValues(
    { type, minValue, maxValue }: ChecklistItemSnapshot,
    { checked, value, actionNote = null }: FillChecklistItemDto,
  ) {
    if (type === 'check') {
      if (checked === undefined || value !== undefined)
        throw badRequestError('checklistItemValueRequired');

      return { checked, value: null, outOfRange: false, actionNote };
    }

    if (value === undefined || checked !== undefined)
      throw badRequestError('checklistItemValueRequired');

    const outOfRange =
      (minValue !== null && value < minValue) ||
      (maxValue !== null && value > maxValue);
    if (outOfRange && !actionNote)
      throw badRequestError('checklistActionNoteRequired');

    return { checked: null, value, outOfRange, actionNote };
  }

  private async withItems(runs: RunRow[]): Promise<ChecklistRunDto[]> {
    const runIds = runs.flatMap(({ id }) => (id ? [id] : []));
    const rows = runIds.length
      ? await this.db
          .select()
          .from(checklistRunItem)
          .where(inArray(checklistRunItem.runId, runIds))
      : [];
    const rowsByKey = new Map(
      rows.map((row) => [`${row.runId}:${row.itemId}`, row]),
    );

    return runs.map(({ templateSnapshot: { name, timing, items }, ...run }) => {
      const runItems = items.map((item) => {
        const row = rowsByKey.get(`${run.id}:${item.id}`);

        return {
          ...item,
          checked: row?.checked ?? null,
          value: row?.value ?? null,
          outOfRange: row?.outOfRange ?? false,
          actionNote: row?.actionNote ?? null,
          filledByName: row?.filledByName ?? null,
          filledByEmail: row?.filledByEmail ?? null,
          filledAt: row?.filledAt ?? null,
        };
      });

      return {
        id: run.id,
        templateId: run.templateId,
        businessDate: run.businessDate,
        startedAt: run.startedAt,
        completedAt: run.completedAt,
        name,
        timing,
        filledCount: runItems.filter(isFilled).length,
        items: runItems,
      };
    });
  }
}
