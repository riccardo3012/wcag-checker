# Immagine ufficiale Playwright: include Chromium e le dipendenze di sistema.
FROM mcr.microsoft.com/playwright:v1.63.0-noble
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev
COPY . .
RUN mkdir -p /app/data && chown -R pwuser /app/data
VOLUME /app/data
ENV NODE_ENV=production PORT=3000
EXPOSE 3000
USER pwuser
CMD ["node", "server.js"]
