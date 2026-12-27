FROM node:22-alpine AS web
WORKDIR /web
COPY frontend/package.json frontend/package-lock.json ./
RUN npm ci
COPY frontend/ ./
RUN npm run build

FROM python:3.12-slim
RUN apt-get update && apt-get install -y --no-install-recommends iputils-ping ieee-data && rm -rf /var/lib/apt/lists/* \
 && useradd --uid 10001 labmap && mkdir /data && chown labmap /data
WORKDIR /srv/backend
COPY backend/requirements.txt ./
RUN pip install --no-cache-dir -r requirements.txt
COPY backend/app ./app
COPY --from=web /web/dist /srv/frontend/dist
ENV LABMAP_DB=/data/labmap.db PORT=8420 PYTHONUNBUFFERED=1
USER labmap
VOLUME /data
EXPOSE 8420
CMD ["sh", "-c", "exec uvicorn app.main:app --host 0.0.0.0 --port $PORT"]
