FROM node:20-alpine

WORKDIR /app

# Instal·lem Ghostscript per optimitzar la mida dels PDFs conservant el text 100% seleccionable
RUN apk add --no-cache ghostscript

# Copiem només els fitxers necessaris per servir FALCÓ
COPY package.json server.js index.html falco_icon.png falco_icon.ico ajuntament_logo.png ./
COPY css ./css
COPY js ./js
COPY lib ./lib
COPY scripts ./scripts

# Opcional: pre-descarrega el model IA NER dins la imatge Docker per a intranets 100% offline:
# docker build --build-arg PRELOAD_AI_MODEL=true -t falco-pdf .
ARG PRELOAD_AI_MODEL=false
RUN mkdir -p /app/models && \
    if [ "$PRELOAD_AI_MODEL" = "true" ]; then node scripts/download-ai-model.js; fi && \
    chown -R node:node /app/models

ENV NODE_ENV=production
ENV PORT=3000

EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=5s --retries=3 \
  CMD wget -qO- http://127.0.0.1:3000/healthz || exit 1

USER node

CMD ["node", "server.js"]
