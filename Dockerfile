FROM node:24-trixie-slim
RUN corepack enable
WORKDIR /app
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm install --frozen-lockfile
COPY . .
EXPOSE 3000
EXPOSE 3000/udp
ENTRYPOINT ["pnpm", "run", "serve"]
