FROM node:22-slim
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN npm run build
RUN mkdir /history && chown node /history
USER node
CMD ["node", "--import", "tsx", "server/main.ts"]
