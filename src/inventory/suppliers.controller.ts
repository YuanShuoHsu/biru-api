import { Body, Controller, Delete, Get, Param, Patch } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { Session, type UserSession } from '@thallesp/nestjs-better-auth';

import { Audit } from '../common/decorators/audit.decorator.js';

import { Roles } from '../menus/decorators/roles.decorator.js';

import { UpdateSupplierDto } from './dto/create-supplier.dto.js';
import { SupplierResponseDto } from './dto/supplier-response.dto.js';
import { SuppliersService } from './suppliers.service.js';

@ApiTags('inventory')
@Controller('suppliers/:supplierId')
export class SuppliersController {
  constructor(private readonly suppliersService: SuppliersService) {}

  @Get()
  @Roles({ purchasing: ['read'] }, 'supplierId')
  @ApiOperation({ summary: '查詢供應商' })
  findOne(
    @Param('supplierId') supplierId: string,
  ): Promise<SupplierResponseDto> {
    return this.suppliersService.findOne(supplierId);
  }

  @Patch()
  @Roles({ purchasing: ['update'] }, 'supplierId')
  @Audit(
    { resource: 'supplier', idSource: { param: 'supplierId' } },
    {
      resource: 'ingredient',
      idSource: [
        { column: 'supplierId', param: 'supplierId' },
        { body: 'ingredientIds' },
      ],
    },
  )
  @ApiOperation({ summary: '更新供應商' })
  update(
    @Param('supplierId') supplierId: string,
    @Body() dto: UpdateSupplierDto,
    @Session() session: UserSession,
  ): Promise<SupplierResponseDto> {
    return this.suppliersService.update(supplierId, dto, session.user.id);
  }

  @Delete()
  @Roles({ purchasing: ['delete'] }, 'supplierId')
  @Audit('supplier', { param: 'supplierId' })
  @ApiOperation({ summary: '刪除供應商' })
  remove(@Param('supplierId') supplierId: string): Promise<void> {
    return this.suppliersService.remove(supplierId);
  }
}
