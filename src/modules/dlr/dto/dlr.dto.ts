import { ApiProperty } from '@nestjs/swagger';
import { IsIn, IsISO8601, IsNotEmpty, IsString } from 'class-validator';
import { DLR_TO_MESSAGE_STATUS } from '../../../common/utils/sms/dlr-status.js';

export const DLR_STATUSES = Object.keys(DLR_TO_MESSAGE_STATUS) as Array<
  keyof typeof DLR_TO_MESSAGE_STATUS
>;

// A delivery receipt as the carrier sends it
export class DlrDto {
  @ApiProperty({ example: 'c-8f3a2b' })
  @IsString()
  @IsNotEmpty()
  carrier_id: string;

  @ApiProperty({ enum: DLR_STATUSES, example: 'DELIVRD' })
  @IsIn(DLR_STATUSES)
  status: keyof typeof DLR_TO_MESSAGE_STATUS;

  @ApiProperty({ example: '2026-12-03T10:00:00.000Z' })
  @IsISO8601()
  timestamp: string;
}
