import pino from "pino";

/**
 * Log ghi ra stderr, để stdout dành cho kết quả lệnh và cho MCP qua stdio. Che mọi trường có tên giống key, token hay header
 * authorization (mục 9 của spec).
 */
export const log = pino({
  level: process.env.LOG_LEVEL ?? "info", base: undefined,
  redact: { paths: ["authorization", "*.authorization", "headers.authorization", "*.headers.authorization", "apiKey", "*.apiKey",
    "api_key", "*.api_key", "token", "*.token", "key", "*.key"], censor: "[hidden]" },
}, pino.destination(2));
