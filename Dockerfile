# Proxify API + download website. The server uses only Node's standard library (node:sqlite,
# node:http, fetch), so there is no npm install step: the image is Node plus the source files.
FROM node:24-slim

ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=8787 \
    DATA_DIR=/data

WORKDIR /app
COPY src/shared ./src/shared
COPY server/src ./server/src
COPY website ./website

# Attach a persistent volume at /data (Railway: right-click the service > Attach volume). Without one,
# every redeploy starts with an empty database. Railway mounts volumes as root and does not allow the
# VOLUME keyword, so the image runs as root and leaves the mount to the platform.
RUN mkdir -p /data
EXPOSE 8787

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||8787)+'/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"

CMD ["node", "--experimental-transform-types", "--no-warnings", "server/src/index.ts"]
