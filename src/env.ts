import { z } from "zod";

const Env = z.object({
  LLM_BASE_URL: z.string().url(),
  LLM_API_KEY: z.string().min(1),
  LLM_MODEL_SMALL: z.string().min(1),
  LLM_MODEL_AGENT: z.string().min(1).optional(),
  DATABASE_URL: z.string().default("postgres://harness:harness@localhost:5432/harness"),
  REDIS_URL: z.string().default("redis://localhost:6379"),
});

export type Env = z.infer<typeof Env>;

/** Đọc biến môi trường khi cần, báo rõ tên biến còn thiếu. Không bao giờ in giá trị. */
export function env(): Env {
  const res = Env.safeParse(process.env);
  if (!res.success) throw new Error(`Missing or invalid env: ${res.error.issues.map(i => i.path.join(".")).join(", ")}`);
  return res.data;
}
