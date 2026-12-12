import { SetMetadata } from '@nestjs/common';

export const ERROR_MESSAGE_KEY = 'errorMessage';

export const ErrorMessage = (message: string) =>
  SetMetadata(ERROR_MESSAGE_KEY, message);
