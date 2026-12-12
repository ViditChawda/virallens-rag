FROM node:24-slim
# openssl: needed by the Prisma migrate engine
RUN apt-get update && apt-get install -y openssl && rm -rf /var/lib/apt/lists/*
WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci

COPY . .
# generate doesn't connect to the DB, but the config reads DATABASE_URL, so give it a dummy one
RUN DATABASE_URL=postgres://x:x@localhost:5432/x npx prisma generate && npx tsc

EXPOSE 4000
# apply migrations, then start the server
CMD ["sh", "-c", "npx prisma migrate deploy && node dist/index.js"]