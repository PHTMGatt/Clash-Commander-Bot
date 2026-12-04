# Optional container build (multi-arch: works on a 64-bit Raspberry Pi OS). systemd is the primary path.
FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts && npm cache clean --force
COPY src ./src
# Exit 78 = bad configuration; use `--restart on-failure:5` rather than `always` so it does not loop.
RUN mkdir -p /app/data && chown -R node:node /app/data
USER node
VOLUME ["/app/data"]
# Secrets come from `docker run --env-file .env`, never from the image.
HEALTHCHECK --interval=2m --timeout=10s --start-period=60s CMD ["node", "src/health.js"]
CMD ["node", "--max-old-space-size=96", "src/index.js"]
