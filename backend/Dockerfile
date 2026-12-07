FROM node:24-bookworm-slim

WORKDIR /app
ENV NODE_ENV=production

COPY package.json package-lock.json ./
RUN npm ci --omit=dev

COPY --chown=node:node src/ ./src/
USER node

EXPOSE 5000
CMD ["node", "src/server.js"]
