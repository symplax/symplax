# Build stage
FROM node:20-slim AS builder

WORKDIR /app

RUN apt-get update -y && apt-get install -y openssl

# Copy package files
COPY package*.json ./
COPY prisma ./prisma/

# Install dependencies
RUN npm install

# Copy source code
COPY . .

# Generate Prisma Client
RUN npm run db:generate

# Build TypeScript
RUN npm run build

# Production stage
FROM node:20-slim
LABEL org.opencontainers.image.licenses="AGPL-3.0-only"
LABEL org.opencontainers.image.source="https://github.com/symplax/symplax"

WORKDIR /app

# pg_dump has to be at least as new as the database it dumps. Debian's own client is older than the
# Postgres 16 a self-hosted install runs, and refuses to dump it, so the 16 client comes from
# PostgreSQL's own repository, beside the one Debian ships.
RUN apt-get update -y && apt-get install -y openssl postgresql-client curl ca-certificates \
 && install -d /usr/share/postgresql-common/pgdg \
 && curl -fsSL -o /usr/share/postgresql-common/pgdg/apt.postgresql.org.asc https://www.postgresql.org/media/keys/ACCC4CF8.asc \
 && . /etc/os-release \
 && echo "deb [signed-by=/usr/share/postgresql-common/pgdg/apt.postgresql.org.asc] https://apt.postgresql.org/pub/repos/apt ${VERSION_CODENAME}-pgdg main" > /etc/apt/sources.list.d/pgdg.list \
 && apt-get update -y && apt-get install -y postgresql-client-16 \
 && rm -rf /var/lib/apt/lists/*

# Copy only necessary files from builder
COPY --from=builder /app/package*.json ./
COPY --from=builder /app/dist ./dist
COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/prisma ./prisma
# The build script a self-hosted install sends to a server to build an app on it
# (src/lib/local-build.ts reads these at runtime).
COPY --from=builder /app/builder/buildspec.codebuild.yml /app/builder/local-build.sh ./builder/
COPY --from=builder /app/builder/base-images ./builder/base-images

# Set environment variables
ENV NODE_ENV=production
ENV PORT=3001
# The release this image is (the workflow passes the git tag), so an install can report it.
ARG SYMPLAX_VERSION=dev
ENV SYMPLAX_VERSION=$SYMPLAX_VERSION

# Expose the API port
EXPOSE 3001

# Start the application. The entrypoint only does something extra on a
# self-hosted install (see docker-entrypoint.sh).
COPY docker-entrypoint.sh /usr/local/bin/symplax-entrypoint
RUN chmod +x /usr/local/bin/symplax-entrypoint
ENTRYPOINT ["symplax-entrypoint"]
CMD ["node", "dist/index.js"]
