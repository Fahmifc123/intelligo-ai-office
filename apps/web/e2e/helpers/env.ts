import { z } from 'zod';

export const E2eEnv = z
  .object({
    NEXT_PUBLIC_SUPABASE_URL: z.url(),
    SUPABASE_SERVICE_ROLE_KEY: z.string().min(1),
    DATABASE_URL: z.string().min(1),
    ORG_ID: z.guid(),
    BASE_URL: z.url().default('http://localhost:3000'),
  })
  .parse({ ...process.env, BASE_URL: process.env.E2E_BASE_URL });
