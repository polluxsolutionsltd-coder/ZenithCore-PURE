# ZenithCore FMIS 4.0 – one image for the API and the CBS payment sandbox.
# Pinned: Alpine 3.24 still ships postgresql16-client (3.25 does not); keep in step with the postgres:16 server
FROM node:22-alpine3.24

# PostgreSQL 16 client tools and bash for scripts/backup.sh and scripts/restore.sh
RUN apk add --no-cache postgresql16-client bash coreutils

WORKDIR /app
COPY package*.json ./
RUN npm install --no-audit --no-fund && npm cache clean --force

COPY . .
# the commit this image was built from (shown in the footer and /api/health)
ARG GIT_SHA=dev
ENV GIT_SHA=$GIT_SHA
RUN npm run build:web \
 && mkdir -p /app/backups /app/content-store \
 && chown -R node:node /app/backups /app/content-store

# Never run as root
USER node
ENV PORT=8080 BACKUP_DIR=/app/backups
EXPOSE 8080

HEALTHCHECK --interval=15s --timeout=5s --start-period=60s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||8080)+'/api/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"

CMD ["npm", "start"]
