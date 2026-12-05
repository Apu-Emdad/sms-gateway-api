import { IsIn, IsNotEmpty, IsString } from 'class-validator';

// Body of POST /submit, as the task's carrier contract defines it (snake_case)
export class SubmitDto {
  // The gateway's own message id; a retry sends the same one
  @IsString()
  @IsNotEmpty()
  message_id: string;

  @IsString()
  @IsNotEmpty()
  to: string;

  @IsString()
  @IsNotEmpty()
  from: string;

  @IsString()
  @IsNotEmpty()
  text: string;

  @IsIn(['GSM7', 'UCS2'])
  encoding: 'GSM7' | 'UCS2';
}
