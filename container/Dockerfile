FROM node:22-slim
WORKDIR /app
ENV NODE_ENV=production
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY mapEvents.mjs auth.mjs hub.mjs presign.mjs server.mjs ./
EXPOSE 8080
USER node
CMD ["node", "server.mjs"]
