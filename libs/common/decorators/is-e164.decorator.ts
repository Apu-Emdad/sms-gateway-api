import { ValidateBy, type ValidationOptions } from 'class-validator';
import { isE164 } from '../utils/sms/phone.js';

// class-validator rule: the value is an E.164 phone number, e.g. +8801711000001
export const IsE164 = (options?: ValidationOptions) =>
  ValidateBy(
    {
      name: 'isE164',
      validator: {
        validate: (value) => typeof value === 'string' && isE164(value),
        defaultMessage: (args) =>
          `${args?.property ?? 'value'} must be an E.164 phone number, e.g. +8801711000001`,
      },
    },
    options,
  );
