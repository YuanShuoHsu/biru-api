import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsBoolean, IsOptional } from 'class-validator';

export const IMPORT_ROW_ACTIONS = ['create', 'update', 'error'] as const;

export type ImportRowAction = (typeof IMPORT_ROW_ACTIONS)[number];

export class CsvUploadDto {
  @ApiProperty({
    type: 'string',
    format: 'binary',
    description: '1 MB 以內、UTF-8（可帶 BOM）的 CSV',
  })
  file: unknown;
}

export class CsvImportQueryDto {
  @ApiPropertyOptional({ description: '只回傳每一列的結果，不寫入' })
  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    value === 'true' ? true : value === 'false' ? false : value,
  )
  @IsBoolean()
  dryRun?: boolean;
}

export class ImportRowErrorDto {
  @ApiPropertyOptional({ description: '出錯的欄位（標題列的名稱）' })
  column?: string;
  code: string;
  @ApiProperty({ description: '已翻譯的錯誤訊息' })
  message: string;
}

export class ImportRowResultDto {
  @ApiProperty({ description: 'CSV 的列號，標題列為 1' })
  row: number;
  @ApiProperty({ enum: IMPORT_ROW_ACTIONS })
  action: ImportRowAction;
  errors: ImportRowErrorDto[];
  @ApiPropertyOptional({
    description: '檔案中的繁體中文名稱；該列欄位數不符或沒填名稱時省略',
  })
  name?: string;
  @ApiPropertyOptional({
    description:
      '匯入食譜時，會因不在檔案裡而從既有食譜刪除的食材（繁體中文名稱）',
  })
  removedIngredients?: string[];
  @ApiPropertyOptional({
    description:
      '匯入品牌品項時，會因不在檔案裡而從既有品項移除的選項群組（繁體中文名稱）',
  })
  removedModifierGroups?: string[];
  @ApiPropertyOptional({
    description: '匯入食譜改綁客製選項時，原本綁定的選項（群組名稱=選項名稱）',
  })
  replacedModifier?: string;
  @ApiPropertyOptional({
    description:
      '匯入食材改綁來源食譜時，原本綁定的食譜（繁體中文名稱，沒有時用其他語言的名稱）',
  })
  replacedRecipe?: string;
}

export class ImportResultDto {
  rows: ImportRowResultDto[];
}
