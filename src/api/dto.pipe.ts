import { PipeTransform } from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { validate, ValidationError } from 'class-validator';
import { InvalidPayloadError } from '../application/errors';

function collectMessages(errors: ValidationError[]): string[] {
  return errors.flatMap((error) => [
    ...Object.values(error.constraints ?? {}),
    ...collectMessages(error.children ?? []),
  ]);
}

export class DtoPipe<T extends object> implements PipeTransform {
  constructor(private readonly dtoClass: new () => T) {}

  async transform(value: unknown): Promise<T> {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
      throw new InvalidPayloadError('Body must be a JSON object');
    }
    const instance = plainToInstance(this.dtoClass, value);
    const errors = await validate(instance, { whitelist: true });
    if (errors.length > 0) {
      throw new InvalidPayloadError(collectMessages(errors).join('; '));
    }
    return instance;
  }
}