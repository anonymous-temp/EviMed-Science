# 科研选题智能分析Agent系统 Dockerfile
#
# Build context is 项目代码/ (docker-compose.yml sets it) so the platform's shared
# service kit (项目代码/service-kit: unified access and the audit trail) is
# copied in beside the app:
#   docker build -f 科研选题/Dockerfile 项目代码/
FROM python:3.11-slim

WORKDIR /app

RUN apt-get update && apt-get install -y --no-install-recommends \
    gcc \
    g++ \
    && rm -rf /var/lib/apt/lists/*

# The lock, not the loose requirements: every version is the one the platform
# tested (an unpinned openai 3.x once broke this engine at import).
COPY 科研选题/requirements.lock .
RUN pip install --no-cache-dir -r requirements.lock

COPY service-kit/evimed_service_kit /app/evimed_service_kit
COPY 科研选题/ .

ENV PYTHONPATH=/app
ENV PYTHONUNBUFFERED=1

# Never run the API as root.
RUN useradd --system --uid 10001 --home /app app \
    && mkdir -p /tmp/research_topic_charts /var/lib/evimed-audit \
    && chown -R app /app /tmp/research_topic_charts /var/lib/evimed-audit
USER app

EXPOSE 8000

CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000"]
