import { z } from "zod";

const EnvSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  PORT: z.coerce.number().int().min(1).max(65535).default(4000),
  HOST: z.string().default("0.0.0.0"),
  DATABASE_URL: z
    .string()
    .min(1)
    .default("postgresql://agent:agent_dev_password@localhost:5432/browser_agent"),
  WEB_ORIGIN: z.string().min(1).default("http://localhost:3000"),
  SESSION_SECRET: z.string().min(16, {
    error: "SESSION_SECRET must be at least 16 characters",
  }),
  COOKIE_DOMAIN: z.string().optional(),
  ADMIN_PASSWORD_HASH: z.string().min(1, {
    error: "ADMIN_PASSWORD_HASH must be set",
  }),
  AI_PROVIDER: z.enum(["deepseek", "anthropic"]).default("deepseek"),
  AI_MODEL: z.string().min(1).default("deepseek-chat"),
  DEEPSEEK_API_KEY: z.string().optional(),
  DEEPSEEK_BASE_URL: z.string().min(1).default("https://api.deepseek.com"),
  ANTHROPIC_API_KEY: z.string().optional(),
  AGENT_MAX_STEPS: z.coerce.number().int().min(1).max(100).default(25),
});

export type ServerConfig = z.infer<typeof EnvSchema>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): ServerConfig {
  return EnvSchema.parse({
    ...env,
    COOKIE_DOMAIN: env.COOKIE_DOMAIN?.trim() ? env.COOKIE_DOMAIN.trim() : undefined,
    DEEPSEEK_API_KEY: env.DEEPSEEK_API_KEY?.trim() ? env.DEEPSEEK_API_KEY.trim() : undefined,
    ANTHROPIC_API_KEY: env.ANTHROPIC_API_KEY?.trim() ? env.ANTHROPIC_API_KEY.trim() : undefined,
  });
}
