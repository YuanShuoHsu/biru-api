import { Controller, Get } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { Session, type UserSession } from '@thallesp/nestjs-better-auth';

import { CustomerSerialsService } from './customer-serials.service.js';
import { MyCustomerSerialDto } from './dto/my-customer-serial.dto.js';

@ApiTags('customer-serials')
@Controller('users/me/customer-serials')
export class MyCustomerSerialsController {
  constructor(
    private readonly customerSerialsService: CustomerSerialsService,
  ) {}

  @Get()
  @ApiOperation({ summary: '我是全品牌與各門市的第幾位顧客' })
  listMine(@Session() session: UserSession): Promise<MyCustomerSerialDto[]> {
    return this.customerSerialsService.listMine(session.user.id);
  }
}
