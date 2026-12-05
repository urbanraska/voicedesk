# syntax=docker/dockerfile:1
FROM python:3.12-slim
ENV PYTHONUNBUFFERED=1 PIP_NO_CACHE_DIR=1 CHROMA_PATH=/data/chroma
WORKDIR /srv
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg curl && rm -rf /var/lib/apt/lists/*
COPY requirements.txt ./
RUN pip install -r requirements.txt
COPY app ./app
COPY eval ./eval
RUN mkdir -p /srv/kb_seed && cp eval/kb/*.md /srv/kb_seed/
ENV KB_SEED_DIR=/srv/kb_seed
RUN useradd -m app && mkdir -p /data/chroma && chown -R app /data /srv
USER app
# Bake the ONNX embedding model into the image so a Cloud Run cold start does not download it. Skipped quietly if the build has no network.
RUN python -c "from chromadb.utils.embedding_functions import ONNXMiniLM_L6_V2 as E; E()(['warm up'])" || echo 'embedding model not pre-downloaded'
EXPOSE 8000
HEALTHCHECK --interval=30s --timeout=5s --start-period=60s CMD curl -fs http://localhost:${PORT:-8000}/healthz || exit 1
CMD ["sh", "-c", "uvicorn app.main:app --host 0.0.0.0 --port ${PORT:-8000}"]
