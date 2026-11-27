# FALCÓ v1.0

**F**usió d'**A**rxius, **L**listat de **C**ontinguts i **O**rdenació.

Aplicació web 100% local i privada per fusionar múltiples PDFs i imatges, generar índexs automàtics paginats i clicables, gestionar pàgines i orientacions, anonimitzar dades personals (manualment, per patrons, OCR o amb IA NER WebAssembly) i optimitzar la mida dels PDFs amb Ghostscript conservant el text 100% seleccionable.

---

## Funcionalitats principals (v1.0)

1. **Pas 1 — Documents i Ordre**
   - Arrossega PDFs, imatges (JPG/PNG) o **carpetes senceres**.
   - Manté les mides i orientacions originals de cada pàgina (vertical, horitzontal, A4, A3...).
   - **Gestor visual de pàgines**: selecciona/exclou pàgines amb miniatures o rangs (`1-3, 5, 8-10`) i gira pàgines individuals o tot el document veient el resultat a l'instant.
   - Seccions separadores a l'índex, ordenació A–Z dins de cada secció, i desar/obrir projectes `.falco.json`.

2. **Pas 2 — Anonimització i Privacitat (sobre tot el dossier unit)**
   - **Detecció automàtica 100% local**: DNI/NIE/CIF, correus electrònics, telèfons, IBAN, dates, **camps de formulari PDF (AcroForm)** i **signatures digitals**, més paraules clau personalitzades.
   - **IA Local WebAssembly (català i castellà)**: model `Xenova/bert-base-multilingual-cased-ner-hrl` per detectar **Noms de persones (PER)**, **Llocs/Adreces (LOC)** i **Organitzacions (ORG)** directament al navegador.
   - **OCR local (Tesseract.js)** per a pàgines escanejades en imatge.
   - **Mode revisió transparent**: permet llegir el text abans de censurar-lo i marcar/desmarcar cada coincidència.
   - **Redacció irreversible**: les pàgines censurades es rasteritzen amb els quadres negres cremats als píxels (impossible copiar el text ocultat).
   - Neteja de metadades del PDF, anonimització ràpida de títols i *Mode enviament segur (aplanar tot)*.

3. **Pas 3 — Exportació i Índex**
   - **Optimització vectorial amb Ghostscript** (`/ebook`, `/screen`, `/printer` + escala de grisos opcional) a dalt de tot, conservant el text 100% seleccionable.
   - Mode **fusió directa sense índex** per defecte, o **índex multipàgina automàtic** activable amb previsualització A4 en directe i **enllaços interns clicables**.
   - **Marcadors laterals (Bookmarks)**, numeració al peu, botó *«Tornar a l'índex»* i **marca d'aigua diagonal** opcional.

---

## Posada en marxa

### Opció A — Docker (Recomanada: inclou Node + Ghostscript)
Producció:
```bash
npm run docker:prod
# (equivalent a: docker compose up -d --build)
```

Desenvolupament (amb canvis en viu sense reconstruir la imatge):
```bash
npm run docker:dev
```
Obre `http://localhost:3000`.

Per construir una imatge lleugera **sense** pre-descarregar IA/OCR (si no els fas servir o prefereixes càrrega sota demanda):
```bash
docker build --build-arg PRELOAD_AI_MODEL=false -t falco-pdf:1.0 .
```

### Opció B — Desplegament a Dokploy (Producció / Intranet 100% offline)
1. A Dokploy, crea un servei de tipus **Application** (més net que Compose per a un sol contenidor).
2. **Provider:** Git / GitHub -> `https://github.com/Vilatorrada/falco.git`, branca **`main`**.
3. **Build Type:** **Dockerfile** (`Dockerfile`, context `.`).
4. **Accés:**
   - **Amb domini:** a **Domains**, assigna el domini, activa HTTPS i indica **Container Port: `3000`**.
   - **Només per IP i port:** a **Advanced → Ports**, afegeix **Published Port** (ex. `3002`) → **Target Port: `3000`**.
5. Fes clic a **Deploy**. El `Dockerfile` ja inclou per defecte **Ghostscript**, el **model IA NER**, **Transformers.js WASM** i **Tesseract OCR (`cat` + `spa`)** dins la imatge (**0 consultes externes**), amb caché de capes perquè futurs *deploys* siguin ràpids i *healthcheck* a `/healthz`.

### Opció C — En local amb Node.js (>= 18)
```bash
npm start
```
*(Opcional: `npm run download-model` per pre-descarregar en local el model IA NER, Transformers WASM i Tesseract OCR).*

---

© 2026 Ajuntament de Sant Joan de Vilatorrada · Tots els drets reservats.
