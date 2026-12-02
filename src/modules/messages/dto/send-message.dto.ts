import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsNotEmpty,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
} from 'class-validator';
import { IsE164 } from '../../../common/decorators/is-e164.decorator.js';

export class SendMessageDto {
  @ApiProperty({ example: '+8801711000001' })
  @IsE164()
  to: string;

  // Sender ID shown on the phone: 1 to 11 letters or digits
  @ApiProperty({ example: 'ACME' })
  @Matches(/^[A-Za-z0-9]{1,11}$/, {
    message: 'from must be 1 to 11 letters or digits',
  })
  from: string;

  @ApiProperty({ example: 'Your OTP is 123456' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(1600)
  text: string;

  // The tenant's own reference, returned as is and usable as a list filter
  @ApiPropertyOptional({ example: 'order-1001' })
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(64)
  client_ref?: string;
}
