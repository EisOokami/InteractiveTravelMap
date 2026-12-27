FROM node:22-alpine AS builder
WORKDIR /app

COPY package*.json ./
RUN npm ci

COPY . .
RUN npm run build


FROM node:22-alpine AS production
WORKDIR /app
ENV NODE_ENV=production

COPY package*.json ./
RUN npm ci --omit=dev && npm cache clean --force

COPY assets ./assets
COPY docs ./docs
COPY --from=builder /app/dist ./dist

RUN mkdir -p /var/logs/app && chown -R node:node /var/logs/app
USER node

EXPOSE 3001

CMD ["node", "dist/app.js"]
