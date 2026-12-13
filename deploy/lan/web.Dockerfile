# Immagine "web" per il rilascio in LAN (PR-10b, docs/release/lan-install.md):
# build del frontend (stadio node) + nginx che serve dist/ e fa da reverse proxy verso il backend.
# Contesto di build: la radice del repository; web.Dockerfile.dockerignore ammette solo i file
# necessari alla build del frontend.

# --- Stadio 1: build del frontend (Node come nel job CI "frontend") -----------------------
FROM node:22-bookworm-slim AS build
WORKDIR /src
# Il binario di Cypress non serve alla build.
ENV CYPRESS_INSTALL_BINARY=0
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY index.html vite.config.mts tsconfig.json postcss.config.cjs tailwind.config.cjs ./
COPY public ./public
COPY src ./src
# Base path "/" (niente GITHUB_PAGES) e API sullo stesso origin (/api/v1, default del client).
RUN npm run build

# --- Stadio 2: nginx -----------------------------------------------------------------------
FROM nginx:1.27-alpine
# Configurazione come template: l'entrypoint dell'immagine sostituisce solo le variabili LAN_*
# (NGINX_ENVSUBST_FILTER), le variabili di nginx ($host, $uri, ...) restano intatte.
ENV NGINX_ENVSUBST_FILTER=^LAN_
RUN rm -f /etc/nginx/conf.d/default.conf
COPY deploy/lan/nginx/inventory-limits.conf /etc/nginx/conf.d/inventory-limits.conf
COPY deploy/lan/nginx/inventory-proxy.conf /etc/nginx/snippets/inventory-proxy.conf
COPY deploy/lan/nginx/inventory.conf.template /etc/nginx/templates/inventory.conf.template
COPY --from=build /src/dist /usr/share/nginx/html
# Permessi espliciti: i file copiati dal checkout (configurazione nginx, public/ finito in dist)
# conservano i permessi d'origine; con un umask restrittivo (077) i worker nginx non li leggerebbero.
RUN chmod -R u=rwX,go=rX /usr/share/nginx/html /etc/nginx/conf.d/inventory-limits.conf \
    /etc/nginx/snippets /etc/nginx/templates
EXPOSE 80 443
HEALTHCHECK --interval=15s --timeout=5s --start-period=10s --retries=5 \
    CMD wget -q -O /dev/null http://127.0.0.1/nginx-health || exit 1
