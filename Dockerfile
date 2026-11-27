FROM node:20-alpine

WORKDIR /app

# 1. Instal·lem Ghostscript per optimitzar la mida dels PDFs conservant el text 100% seleccionable
RUN apk add --no-cache ghostscript

# 2. Pre-descarreguem el model IA NER, Transformers WASM i Tesseract OCR (cat+spa) dins la imatge
#    Aquesta capa va ABANS del codi font perquè els futurs deploys a Dokploy reaprofitin la caché!
#    (Si vols una imatge lleugera sense IA/OCR precarregats: --build-arg PRELOAD_AI_MODEL=false)
COPY scripts ./scripts
ARG PRELOAD_AI_MODEL=true
RUN mkdir -p /app/models /app/lib && \
    if [ "$PRELOAD_AI_MODEL" = "true" ]; then node scripts/download-ai-model.js; fi && \
    chown -R node:node /app/models /app/lib

# 3. Copiem els fitxers de l'aplicació FALCÓ
COPY package.json server.js index.html falco_icon.png falco_icon.ico ajuntament_logo.png ./
COPY css ./css
COPY js ./js
COPY lib ./lib

ENV NODE_ENV=production
ENV PORT=3000

EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=5s --retries=3 \
  CMD wget -qO- http://127.0.0.1:3000/healthz || exit 1

USER node

CMD ["node", "server.js"]
