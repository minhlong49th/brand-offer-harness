# Một image, hai service trên Dokploy: api (pnpm harness api) và worker (pnpm harness worker).
FROM node:22-slim
WORKDIR /app
ENV COREPACK_ENABLE_DOWNLOAD_PROMPT=0
RUN corepack enable
COPY package.json pnpm-lock.yaml ./
RUN pnpm install --frozen-lockfile
COPY . .
ENV NODE_ENV=production HARNESS_CONFIG=config/harness.yaml PORT=3000
# Thư mục out/ nên gắn volume để file xuất còn sau khi container khởi động lại.
VOLUME ["/app/out"]
EXPOSE 3000
CMD ["pnpm", "harness", "api"]
