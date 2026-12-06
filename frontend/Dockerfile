# Build context: repository root (see docker-compose.yml `web` service).
FROM node:22-alpine AS build
WORKDIR /app
COPY frontend/package.json frontend/package-lock.json ./
RUN npm ci
COPY frontend/ ./
RUN npm run build

FROM nginx:alpine
COPY deploy/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /app/dist /usr/share/nginx/html
# Files from public/ keep the build host's modes; a checkout made with a
# strict umask would make nginx answer 403 for icons and worklets.
RUN chmod -R a+rX /usr/share/nginx/html
EXPOSE 80
