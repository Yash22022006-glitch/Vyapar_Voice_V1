FROM node:22-slim

WORKDIR /app

# Install dependencies cleanly (supports npm without requiring package-lock.json)
COPY package.json ./
RUN npm install --no-audit --no-fund

# Copy application source
COPY . .

# Build Vite frontend bundle into dist/
RUN npm run build

# Ensure local persistence directory exists
RUN mkdir -p /app/data/recordings

ENV NODE_ENV=production
ENV PORT=3000

EXPOSE 3000

CMD ["npm", "start"]
