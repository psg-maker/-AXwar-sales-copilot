FROM node:24-alpine
WORKDIR /app
ENV NODE_ENV=production
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY public ./public
COPY server ./server
# server/data/w07.json(원자료 파생)이 있으면 그것으로, 없으면 합성 시험 데이터로 시작
USER node
CMD ["node", "server/index.js"]
