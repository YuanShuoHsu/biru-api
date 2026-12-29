import { ApiProperty } from '@nestjs/swagger';

import {
  PRINTER_PROBLEMS,
  type PrinterProblem,
} from '../../printers/cloud-prnt.js';
import { PrinterDto } from '../../printers/dto/printer.dto.js';

export class LabelPrinterSettingDto {
  @ApiProperty({ nullable: true, type: PrinterDto })
  printer: PrinterDto | null;
}

export class LabelPrinterStatusDto {
  @ApiProperty({ description: '門市已設定標籤機' }) configured: boolean;
  @ApiProperty({ description: '標籤機最近仍有來拉列印工作' }) online: boolean;
  @ApiProperty({
    description: '標籤機最近一次回報的狀況，正常為 null',
    enum: PRINTER_PROBLEMS,
    enumName: 'PrinterProblem',
    nullable: true,
  })
  problem: PrinterProblem | null;
  @ApiProperty({ nullable: true, type: Date }) lastSeenAt: Date | null;
}
