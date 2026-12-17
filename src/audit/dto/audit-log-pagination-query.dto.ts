import { ApiPropertyOptional } from '@nestjs/swagger';

import { Transform } from 'class-transformer';
import { IsBoolean, IsIn, IsOptional, IsString } from 'class-validator';

import { PaginationQueryDto } from '../../common/dto/pagination-query.dto.js';

import {
  AUDIT_LOG_RESOURCES,
  type AuditLogResource,
} from './audit-log-response.dto.js';

export const AUDIT_LOG_STRING_FILTER_FIELDS = [
  'actorName',
  'actorEmail',
  'resourceId',
] as const;
export const PLATFORM_ORGANIZATION_ID = 'platform';

export const AUDIT_LOG_ENUM_FILTER_FIELDS = [
  'organizationId',
  'resource',
  'action',
] as const;
export const AUDIT_LOG_DATE_FILTER_FIELDS = ['createdAt'] as const;
const AUDIT_LOG_ALL_FILTER_FIELDS = [
  ...AUDIT_LOG_STRING_FILTER_FIELDS,
  ...AUDIT_LOG_ENUM_FILTER_FIELDS,
  ...AUDIT_LOG_DATE_FILTER_FIELDS,
] as const;

type AuditLogFilterField = (typeof AUDIT_LOG_ALL_FILTER_FIELDS)[number];

const AUDIT_LOG_SORT_FIELDS = [
  'organizationId',
  'actorName',
  'actorEmail',
  'resource',
  'action',
  'createdAt',
] as const;

type AuditLogSortField = (typeof AUDIT_LOG_SORT_FIELDS)[number];

export class AuditLogPaginationQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ enum: AUDIT_LOG_RESOURCES, enumName: 'AuditResource' })
  @IsOptional()
  @IsIn(AUDIT_LOG_RESOURCES)
  resource?: AuditLogResource;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  resourceId?: string;

  @ApiPropertyOptional({ description: '只列出此操作者的紀錄' })
  @IsOptional()
  @IsString()
  actorId?: string;

  @ApiPropertyOptional({
    description: '篩出祖先含此 id 的紀錄,例如某張券的所有發放',
  })
  @IsOptional()
  @IsString()
  ancestorId?: string;

  @ApiPropertyOptional({
    description: '連同祖先含 resourceId 的紀錄一起列出，例如訂單的發票',
  })
  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    value === 'true' ? true : value === 'false' ? false : value,
  )
  @IsBoolean()
  includeDescendants?: boolean;

  @ApiPropertyOptional({
    enum: AUDIT_LOG_ALL_FILTER_FIELDS,
    enumName: 'AuditLogFilterField',
  })
  @IsOptional()
  @IsIn(AUDIT_LOG_ALL_FILTER_FIELDS)
  filterField?: AuditLogFilterField;

  @ApiPropertyOptional({
    enum: AUDIT_LOG_SORT_FIELDS,
    enumName: 'AuditLogSortField',
  })
  @IsOptional()
  @IsIn(AUDIT_LOG_SORT_FIELDS)
  sortBy?: AuditLogSortField;
}
