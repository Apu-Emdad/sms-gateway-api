import { ApiProperty } from '@nestjs/swagger';
import { IsUrl, ValidateIf } from 'class-validator';

export class SetCallbackUrlDto {
  // null turns webhooks off; require_tld false allows Docker hostnames
  @ApiProperty({
    type: String,
    nullable: true,
    example: 'https://example.com/sms-webhook',
  })
  @ValidateIf((dto: SetCallbackUrlDto) => dto.url !== null)
  @IsUrl({
    require_tld: false,
    require_protocol: true,
    protocols: ['http', 'https'],
  })
  url: string | null;
}
