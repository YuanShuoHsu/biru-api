import { Inject, Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';

import { and, count, desc, eq, type SQL } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';

import {
  ingredient,
  ingredientIncident,
  inventoryLot,
  inventoryTransaction,
} from '../db/schema/inventory.js';
import { order } from '../db/schema/orders.js';
import { user } from '../db/schema/users.js';
import { DRIZZLE, type DrizzleDB } from '../drizzle/drizzle.module.js';

import type {
  CreateIngredientIncidentDto,
  IngredientIncidentListResponseDto,
  IngredientIncidentQueryDto,
  IngredientIncidentResponseDto,
  UpdateIngredientIncidentDto,
} from './dto/ingredient-incident.dto.js';
import { badRequestError, notFoundError } from './inventory-errors.js';

const resolver = alias(user, 'resolver');

@Injectable()
export class IngredientIncidentsService {
  constructor(@Inject(DRIZZLE) private readonly db: DrizzleDB) {}

  async findAll(
    organizationId: string,
    { limit = 10, lotId, offset = 0 }: IngredientIncidentQueryDto = {},
  ): Promise<IngredientIncidentListResponseDto> {
    const where = and(
      eq(ingredientIncident.organizationId, organizationId),
      lotId ? eq(ingredientIncident.lotId, lotId) : undefined,
    );
    const [data, [{ total }]] = await Promise.all([
      this.select(where)
        .orderBy(
          desc(ingredientIncident.discoveredAt),
          desc(ingredientIncident.id),
        )
        .limit(limit)
        .offset(offset),
      this.db.select({ total: count() }).from(ingredientIncident).where(where),
    ]);

    return { data, total };
  }

  async create(
    organizationId: string,
    { discoveredAt, lotId, orderId, reason }: CreateIngredientIncidentDto,
    createdBy: string,
  ): Promise<IngredientIncidentResponseDto> {
    if (!lotId && !orderId) throw badRequestError('incidentTargetRequired');

    const [lot] = lotId
      ? await this.db
          .select({
            ingredientName: ingredient.name,
            supplierLotNumber: inventoryTransaction.supplierLotNumber,
          })
          .from(inventoryLot)
          .innerJoin(ingredient, eq(ingredient.id, inventoryLot.ingredientId))
          .leftJoin(
            inventoryTransaction,
            eq(inventoryTransaction.id, inventoryLot.transactionId),
          )
          .where(
            and(
              eq(inventoryLot.id, lotId),
              eq(inventoryLot.organizationId, organizationId),
            ),
          )
      : [];
    if (lotId && !lot) throw notFoundError('lotNotFound');
    if (orderId) {
      const [found] = await this.db
        .select({ id: order.id })
        .from(order)
        .where(and(eq(order.id, orderId), eq(order.sellerId, organizationId)));
      if (!found) throw notFoundError('orderNotFound');
    }

    const id = randomUUID();
    await this.db.insert(ingredientIncident).values({
      ...lot,
      id,
      createdBy,
      discoveredAt,
      lotId,
      orderId,
      organizationId,
      reason,
    });

    return this.findOne(organizationId, id);
  }

  async update(
    organizationId: string,
    id: string,
    { action, discoveredAt, reason, resolved }: UpdateIngredientIncidentDto,
    resolvedBy: string,
  ): Promise<IngredientIncidentResponseDto> {
    const own = and(
      eq(ingredientIncident.id, id),
      eq(ingredientIncident.organizationId, organizationId),
    );
    await this.db.transaction(async (tx) => {
      const [current] = await tx
        .select({
          action: ingredientIncident.action,
          resolvedAt: ingredientIncident.resolvedAt,
        })
        .from(ingredientIncident)
        .where(own)
        .for('update');
      if (!current) throw notFoundError('incidentNotFound');
      if (resolved && !(action ?? current.action))
        throw badRequestError('incidentActionRequired');

      await tx
        .update(ingredientIncident)
        .set({
          action,
          discoveredAt,
          reason,
          updatedAt: new Date(),
          ...(resolved &&
            !current.resolvedAt && { resolvedAt: new Date(), resolvedBy }),
          ...(resolved === false && { resolvedAt: null, resolvedBy: null }),
        })
        .where(own);
    });

    return this.findOne(organizationId, id);
  }

  private async findOne(
    organizationId: string,
    id: string,
  ): Promise<IngredientIncidentResponseDto> {
    const [found] = await this.select(
      and(
        eq(ingredientIncident.id, id),
        eq(ingredientIncident.organizationId, organizationId),
      ),
    );
    if (!found) throw notFoundError('incidentNotFound');

    return found;
  }

  private select(where: SQL | undefined) {
    return this.db
      .select({
        id: ingredientIncident.id,
        action: ingredientIncident.action,
        confirmationNumber: order.confirmationNumber,
        createdAt: ingredientIncident.createdAt,
        createdByEmail: user.email,
        createdByName: user.name,
        discoveredAt: ingredientIncident.discoveredAt,
        ingredientId: inventoryLot.ingredientId,
        ingredientName: ingredientIncident.ingredientName,
        lotId: ingredientIncident.lotId,
        orderId: ingredientIncident.orderId,
        reason: ingredientIncident.reason,
        resolvedAt: ingredientIncident.resolvedAt,
        resolvedByEmail: resolver.email,
        resolvedByName: resolver.name,
        supplierLotNumber: ingredientIncident.supplierLotNumber,
        updatedAt: ingredientIncident.updatedAt,
      })
      .from(ingredientIncident)
      .leftJoin(inventoryLot, eq(inventoryLot.id, ingredientIncident.lotId))
      .leftJoin(order, eq(order.id, ingredientIncident.orderId))
      .leftJoin(user, eq(user.id, ingredientIncident.createdBy))
      .leftJoin(resolver, eq(resolver.id, ingredientIncident.resolvedBy))
      .where(where);
  }
}
