import { Inject, Injectable } from '@nestjs/common';

import { asc, eq, sql } from 'drizzle-orm';

import { customerSerial } from '../db/schema/customer-serials.js';
import { organization } from '../db/schema/organizations.js';
import { DRIZZLE, type DrizzleDB } from '../drizzle/drizzle.module.js';

import type { MyCustomerSerialDto } from './dto/my-customer-serial.dto.js';

@Injectable()
export class CustomerSerialsService {
  constructor(@Inject(DRIZZLE) private readonly db: DrizzleDB) {}

  listMine(userId: string): Promise<MyCustomerSerialDto[]> {
    return this.db
      .select({
        organization: { name: organization.name, slug: organization.slug },
        serial: customerSerial.serial,
        issuedAt: customerSerial.issuedAt,
      })
      .from(customerSerial)
      .leftJoin(
        organization,
        eq(organization.id, customerSerial.organizationId),
      )
      .where(eq(customerSerial.userId, userId))
      .orderBy(
        sql`${customerSerial.organizationId} IS NOT NULL`,
        asc(customerSerial.issuedAt),
      );
  }
}
