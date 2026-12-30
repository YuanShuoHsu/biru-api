import type { ServiceCallType } from '../db/schema/service-calls.js';

export const SERVICE_CALL_CREATED_EVENT = 'serviceCall.created';
export const SERVICE_CALL_UPDATED_EVENT = 'serviceCall.updated';

export interface ServiceCallCreatedEvent {
  organizationId: string;
  serviceCallId: string;
  tableNumber: number;
  type: ServiceCallType;
}

export interface ServiceCallUpdatedEvent {
  organizationId: string;
  tableNumber: number;
}
