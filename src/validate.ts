import { z } from 'zod';
import { badRequest } from './errors.ts';

/** Parse and validate input; throws a 400 AppError with field details. */
export function parse<S extends z.ZodTypeAny>(schema: S, data: unknown): z.output<S> {
  const result = schema.safeParse(data);
  if (!result.success) {
    const details = result.error.issues.map((i) => ({
      field: i.path.join('.') || '(root)',
      message: i.message,
    }));
    throw badRequest('Validation failed', 'validation_error', details);
  }
  return result.data;
}

export const idParam = z.string().min(1).max(64);

export const pagination = {
  limit: z.coerce.number().int().min(1).max(200).default(25),
  offset: z.coerce.number().int().min(0).default(0),
};

export const uuidish = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[A-Za-z0-9_-]+$/, 'identifier must be alphanumeric');