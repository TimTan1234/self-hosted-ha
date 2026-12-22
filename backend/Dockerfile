FROM python:3.12-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    CONFIG_DIR=/config \
    DB_PATH=/data/hub.db \
    UVICORN_WS_MAX_SIZE=262144 \
    UVICORN_WS_MAX_QUEUE=8

WORKDIR /srv
COPY pyproject.toml requirements.lock ./
COPY app ./app
RUN pip install --no-cache-dir -c requirements.lock . && pip check && mkdir -p /data

EXPOSE 8000
CMD ["uvicorn", "app.main:create_app", "--factory", "--host", "0.0.0.0", "--port", "8000"]
