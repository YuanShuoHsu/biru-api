import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';

import { CreateIngredientBatchDto } from './create-ingredient-batch.dto.js';
import { CreateIngredientWasteDto } from './create-ingredient-waste.dto.js';
import {
  CreateIngredientDto,
  UpdateIngredientDto,
} from './create-ingredient.dto.js';
import { CreateInventoryReceiptDto } from './create-inventory-receipt.dto.js';
import { CreateInventoryTransactionDto } from './create-inventory-transaction.dto.js';
import { CreateProductWasteDto } from './create-product-waste.dto.js';
import { CreateSupplierDto } from './create-supplier.dto.js';
import { CreatePurchaseOrderDto } from './purchase-order.dto.js';

describe('庫存備註', () => {
  it.each<{ dto: new () => { note?: string | null } }>([
    { dto: CreateIngredientBatchDto },
    { dto: CreateIngredientDto },
    { dto: CreateIngredientWasteDto },
    { dto: CreateInventoryReceiptDto },
    { dto: CreateInventoryTransactionDto },
    { dto: CreateProductWasteDto },
    { dto: CreatePurchaseOrderDto },
    { dto: CreateSupplierDto },
    { dto: UpdateIngredientDto },
  ])('$dto.name 去掉前後空白，超過 500 字就拒絕', async ({ dto }) => {
    const noteErrorsOf = async (note: string | null) =>
      (await validate(plainToInstance(dto, { note }))).filter(
        ({ property }) => property === 'note',
      );

    expect(plainToInstance(dto, { note: ' 過期 ' }).note).toBe('過期');
    expect(await noteErrorsOf(null)).toEqual([]);
    expect(await noteErrorsOf('字'.repeat(500))).toEqual([]);
    expect(await noteErrorsOf('字'.repeat(501))).toHaveLength(1);
  });

  it('盤點帶入的異動原因用同一個上限', async () => {
    const errorsOf = async (transactionNote: string) =>
      (
        await validate(
          plainToInstance(UpdateIngredientDto, { transactionNote }),
        )
      ).map(({ property }) => property);

    expect(await errorsOf('字'.repeat(500))).toEqual([]);
    expect(await errorsOf('字'.repeat(501))).toEqual(['transactionNote']);
  });
});
