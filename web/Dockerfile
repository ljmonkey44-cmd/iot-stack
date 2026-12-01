FROM node:22-alpine
WORKDIR /app

# nejdřív jen závislosti (lepší cache při buildu)
COPY package*.json ./
RUN npm ci --omit=dev

COPY server.js ./
COPY public ./public

# neběžet jako root
USER node
EXPOSE 8080
CMD ["node", "server.js"]
