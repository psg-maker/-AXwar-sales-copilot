FROM node:24-alpine
WORKDIR /app
ENV NODE_ENV=production
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY public ./public
COPY server ./server
# 원본 파생 자료(server/data/w07.json)는 Git·이미지에 넣지 않는다 → 합성 시험 데이터로 시작
USER node
CMD ["node", "server/index.js"]
