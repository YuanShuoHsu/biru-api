import { SetMetadata } from '@nestjs/common';

import type { AuditAction, AuditedResource } from '../../db/schema/audit.js';

export const AUDIT_KEY = 'audit';

export type AuditIdSource =
  | { id: string }
  | { column: string; id: string }
  | { param: string }
  | { body: string }
  | { body: string; key: string }
  | { response: true }
  | { column: string; param: string }
  | { column: string; body: string }
  | { column: string; response: true }
  | { column: string; organization: true };

export type AuditSubTable =
  | 'catalogItemAddOn'
  | 'catalogItemComboChoice'
  | 'catalogItemExcludedModifier'
  | 'catalogItemModifierGroup'
  | 'catalogMedia'
  | 'catalogModifierRule'
  | 'cashDeviceEvent'
  | 'checklistStoreSetting'
  | 'checklistTemplateItem'
  | 'customerReward'
  | 'deliveryPlatformStore'
  | 'diningTable'
  | 'diningTableCombination'
  | 'equipmentMaintenanceTaskMenuItem'
  | 'invoiceSetting'
  | 'manualPrintJob'
  | 'offer'
  | 'operatingType'
  | 'orderItem'
  | 'orderLabelSetting'
  | 'orderQrSecret'
  | 'organizationWifi'
  | 'partnerCode'
  | 'partnerSettlement'
  | 'paymentMerchant'
  | 'printer'
  | 'purchaseOrderItem'
  | 'recipeIngredient'
  | 'refund'
  | 'reservationTable'
  | 'specialHours'
  | 'storeLayout'
  | 'takeawayPackaging';

export type AuditVia = { table: AuditSubTable; ownerColumn: string };

export type AuditTarget = {
  resource: AuditedResource;
  idSource: AuditIdSource | AuditIdSource[];
  via?: AuditVia;
  action?: AuditAction;
};

export type AuditMetadata = AuditTarget[];

type AuditArgs = [AuditedResource, AuditIdSource] | AuditTarget[];

const isSingleTarget = (
  args: AuditArgs,
): args is [AuditedResource, AuditIdSource] => typeof args[0] === 'string';

export function Audit(
  resource: AuditedResource,
  idSource: AuditIdSource,
): MethodDecorator;
export function Audit(...targets: AuditTarget[]): MethodDecorator;
export function Audit(...args: AuditArgs): MethodDecorator {
  const targets: AuditMetadata = isSingleTarget(args)
    ? [{ resource: args[0], idSource: args[1] }]
    : args;

  return SetMetadata(AUDIT_KEY, targets);
}
