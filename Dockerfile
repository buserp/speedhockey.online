FROM node:24-slim
RUN corepack enable
WORKDIR /app
COPY package.json pnpm-lock.yaml ./
RUN pnpm install --frozen-lockfile
COPY . .
EXPOSE 3000
EXPOSE 3000/udp
ENTRYPOINT ["pnpm", "run", "serve"]
