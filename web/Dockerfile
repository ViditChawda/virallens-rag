FROM node:24-slim
WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci

COPY . .
# NEXT_PUBLIC_* values are baked in at build time
ENV NEXT_PUBLIC_API_URL=/api
RUN npm run build

EXPOSE 3000
CMD ["npm", "start"]