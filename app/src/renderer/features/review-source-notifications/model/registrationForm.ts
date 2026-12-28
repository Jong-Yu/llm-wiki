import { z } from 'zod';
import { registrationContentOriginsSchema } from '@contracts/registrationDrafts.contract';

export const contentSchema = z.object({
  contents: z.record(z.string(), z.string()),
  blanks: z.array(z.string()),
  target: z.string(),
  contentOrigins: registrationContentOriginsSchema,
});

export type ContentValues = z.infer<typeof contentSchema>;
