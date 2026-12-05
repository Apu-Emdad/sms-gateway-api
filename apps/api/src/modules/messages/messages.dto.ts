import { ApiProperty, ApiPropertyOptional, PickType } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsIn,
  IsInt,
  IsISO8601,
  IsNotEmpty,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { IsE164 } from '@app/common/decorators/is-e164.decorator.js';
import { MessageStatus } from '@app/infra/generated/prisma/enums.js';

export const MAX_BATCH_SIZE = 1000;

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

export class SendBatchDto {
  @ApiProperty({ type: [SendMessageDto], maxItems: MAX_BATCH_SIZE })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_BATCH_SIZE)
  @ValidateNested({ each: true })
  @Type(() => SendMessageDto)
  messages: SendMessageDto[];
}

// Same rules as sending, for the fields the price depends on
export class QuoteMessageDto extends PickType(SendMessageDto, [
  'to',
  'text',
] as const) {}

export class ListMessagesDto {
  @ApiPropertyOptional({ enum: MessageStatus })
  @IsOptional()
  @IsIn(Object.values(MessageStatus))
  status?: MessageStatus;

  @ApiPropertyOptional({ example: '2026-12-01T00:00:00.000Z' })
  @IsOptional()
  @IsISO8601()
  from?: string;

  // Created before this time
  @ApiPropertyOptional({ example: '2026-12-31T00:00:00.000Z' })
  @IsOptional()
  @IsISO8601()
  to?: string;

  @ApiPropertyOptional({ example: 'order-1001' })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  client_ref?: string;

  @ApiPropertyOptional({ default: 1 })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page: number = 1;

  @ApiPropertyOptional({ default: 20, maximum: 100 })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit: number = 20;
}
