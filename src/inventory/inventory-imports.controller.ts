import {
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Post,
  Query,
  StreamableFile,
  UseInterceptors,
} from '@nestjs/common';
import {
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiProduces,
  ApiTags,
} from '@nestjs/swagger';
import { Session, type UserSession } from '@thallesp/nestjs-better-auth';
import type {} from 'multer';

import {
  CsvFile,
  CsvUpload,
} from '../common/decorators/csv-upload.decorator.js';
import {
  CsvImportQueryDto,
  ImportResultDto,
} from '../common/dto/csv-import.dto.js';

import { OrganizationId } from '../menus/decorators/organization-id.decorator.js';
import { HasPermission } from '../menus/decorators/permission.decorator.js';
import { Roles } from '../menus/decorators/roles.decorator.js';
import { MenuEventsInterceptor } from '../menus/interceptors/menu-events.interceptor.js';

import { IngredientImportService } from './ingredient-import.service.js';
import { RecipeImportService } from './recipe-import.service.js';
import { SupplierImportService } from './supplier-import.service.js';

@ApiTags('inventory')
@ApiParam({ name: 'organizationSlug', type: String })
@Controller('organizations/:organizationSlug/imports')
export class InventoryImportsController {
  constructor(
    private readonly ingredientImportService: IngredientImportService,
    private readonly recipeImportService: RecipeImportService,
    private readonly supplierImportService: SupplierImportService,
  ) {}

  @Get('suppliers/template.csv')
  @Roles(
    { purchasing: { actions: ['create', 'update'], connector: 'OR' } },
    'organizationSlug',
  )
  @ApiOperation({ summary: '下載供應商匯入範本 CSV' })
  @ApiProduces('text/csv')
  @ApiOkResponse({ schema: { type: 'string' } })
  supplierTemplate(): StreamableFile {
    return new StreamableFile(
      Buffer.from(this.supplierImportService.template()),
      {
        type: 'text/csv; charset=utf-8',
        disposition: 'attachment; filename="suppliers.csv"',
      },
    );
  }

  @Post('suppliers')
  @HttpCode(HttpStatus.OK)
  @Roles(
    { purchasing: { actions: ['create', 'update'], connector: 'OR' } },
    'organizationSlug',
  )
  @CsvUpload()
  @ApiOperation({
    summary: '以 CSV 匯入供應商：同名更新、沒有就新增；任一列有錯就全部不寫入',
  })
  importSuppliers(
    @OrganizationId() organizationId: string,
    @Query() { dryRun }: CsvImportQueryDto,
    @CsvFile() file: Express.Multer.File,
    @HasPermission({ purchasing: ['create'] }) canCreate: boolean,
    @HasPermission({ purchasing: ['update'] }) canUpdate: boolean,
    @Session() session: UserSession,
  ): Promise<ImportResultDto> {
    return this.supplierImportService.import(organizationId, file.buffer, {
      dryRun,
      canCreate,
      canUpdate,
      actor: session.user,
    });
  }

  @Get('ingredients/template.csv')
  @Roles(
    { inventory: { actions: ['create', 'update'], connector: 'OR' } },
    'organizationSlug',
  )
  @ApiOperation({ summary: '下載食材匯入範本 CSV' })
  @ApiProduces('text/csv')
  @ApiOkResponse({ schema: { type: 'string' } })
  ingredientTemplate(): StreamableFile {
    return new StreamableFile(
      Buffer.from(this.ingredientImportService.template()),
      {
        type: 'text/csv; charset=utf-8',
        disposition: 'attachment; filename="ingredients.csv"',
      },
    );
  }

  @Post('ingredients')
  @HttpCode(HttpStatus.OK)
  @Roles(
    { inventory: { actions: ['create', 'update'], connector: 'OR' } },
    'organizationSlug',
  )
  @UseInterceptors(MenuEventsInterceptor)
  @CsvUpload()
  @ApiOperation({
    summary:
      '以 CSV 匯入食材：以繁體中文名稱比對，同名更新、沒有就新增；任一列有錯就全部不寫入',
  })
  importIngredients(
    @OrganizationId() organizationId: string,
    @Query() { dryRun }: CsvImportQueryDto,
    @CsvFile() file: Express.Multer.File,
    @HasPermission({ inventory: ['create'] }) canCreate: boolean,
    @HasPermission({ inventory: ['update'] }) canUpdate: boolean,
    @Session() session: UserSession,
  ): Promise<ImportResultDto> {
    return this.ingredientImportService.import(organizationId, file.buffer, {
      dryRun,
      canCreate,
      canUpdate,
      actor: session.user,
    });
  }

  @Get('recipes/template.csv')
  @Roles(
    { inventory: { actions: ['create', 'update'], connector: 'OR' } },
    'organizationSlug',
  )
  @ApiOperation({ summary: '下載食譜匯入範本 CSV' })
  @ApiProduces('text/csv')
  @ApiOkResponse({ schema: { type: 'string' } })
  recipeTemplate(): StreamableFile {
    return new StreamableFile(
      Buffer.from(this.recipeImportService.template()),
      {
        type: 'text/csv; charset=utf-8',
        disposition: 'attachment; filename="recipes.csv"',
      },
    );
  }

  @Post('recipes')
  @HttpCode(HttpStatus.OK)
  @Roles(
    { inventory: { actions: ['create', 'update'], connector: 'OR' } },
    'organizationSlug',
  )
  @UseInterceptors(MenuEventsInterceptor)
  @CsvUpload()
  @ApiOperation({
    summary:
      '以 CSV 匯入食譜：以繁體中文名稱比對，同名更新、沒有就新增，材料有填時整份取代、留白不改；任一列有錯就全部不寫入',
  })
  importRecipes(
    @OrganizationId() organizationId: string,
    @Query() { dryRun }: CsvImportQueryDto,
    @CsvFile() file: Express.Multer.File,
    @HasPermission({ inventory: ['create'] }) canCreate: boolean,
    @HasPermission({ inventory: ['update'] }) canUpdate: boolean,
    @HasPermission({ inventory: ['delete'] }) canDelete: boolean,
    @Session() session: UserSession,
  ): Promise<ImportResultDto> {
    return this.recipeImportService.import(organizationId, file.buffer, {
      dryRun,
      canCreate,
      canUpdate,
      canDelete,
      actor: session.user,
    });
  }
}
