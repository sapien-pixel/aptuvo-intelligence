# Trip planner demo MCP server. Build from the REPO ROOT (it is a pnpm workspace):
#   docker build -f examples/demo-app/Dockerfile \
#     --build-arg DEMO_PUBLISHABLE_KEY=trib_pub_... --build-arg TRIBUTARY_ENDPOINT=https://... .
# Runtime env: TRIBUTARY_KEY (secret, never baked into the image), TRIBUTARY_ENDPOINT, PORT.
FROM node:24-slim

ENV PNPM_HOME=/pnpm PATH=/pnpm:$PATH COREPACK_ENABLE_DOWNLOAD_PROMPT=0
RUN corepack enable

WORKDIR /app
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json tsconfig.base.json turbo.json ./
COPY packages/schema/package.json packages/schema/
COPY packages/sdk/package.json packages/sdk/
COPY packages/widget/package.json packages/widget/
COPY examples/demo-app/package.json examples/demo-app/
RUN pnpm install --frozen-lockfile --filter "demo-app..."

COPY packages/schema packages/schema
COPY packages/sdk packages/sdk
COPY packages/widget packages/widget
COPY examples/demo-app examples/demo-app

# The UI bundle embeds the publishable key and ingest endpoint at build time;
# build-ui fails if DEMO_PUBLISHABLE_KEY is missing in production.
ARG DEMO_PUBLISHABLE_KEY
ARG TRIBUTARY_ENDPOINT
RUN NODE_ENV=production pnpm --filter "demo-app..." run build

ENV NODE_ENV=production HOST=0.0.0.0 PORT=8787
WORKDIR /app/examples/demo-app
EXPOSE 8787
CMD ["node", "dist/http.js"]
