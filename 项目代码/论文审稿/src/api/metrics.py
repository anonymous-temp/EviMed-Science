"""
Prometheus metrics for monitoring the review service
"""
from prometheus_client import Counter, Histogram, Gauge, generate_latest, CONTENT_TYPE_LATEST
from fastapi import FastAPI, Response
from starlette.middleware.base import BaseHTTPMiddleware
from starlette.requests import Request
import time


# Define metrics
REQUEST_COUNT = Counter(
    'review_api_requests_total',
    'Total number of API requests',
    ['method', 'endpoint', 'status']
)

REQUEST_DURATION = Histogram(
    'review_api_request_duration_seconds',
    'API request duration in seconds',
    ['method', 'endpoint']
)

ACTIVE_JOBS = Gauge(
    'review_active_jobs',
    'Number of currently active review jobs'
)

JOB_STATUS_COUNTER = Counter(
    'review_jobs_total',
    'Total number of review jobs by status',
    ['status']
)

LLM_CALLS_TOTAL = Counter(
    'review_llm_calls_total',
    'Total number of LLM API calls',
    ['agent_type', 'model', 'status']
)

LLM_CALL_DURATION = Histogram(
    'review_llm_call_duration_seconds',
    'LLM API call duration in seconds',
    ['agent_type', 'model']
)

LLM_TOKENS_TOTAL = Counter(
    'review_llm_tokens_total',
    'Total number of tokens used',
    ['agent_type', 'model', 'type']  # type: input or output
)

REVIEW_DURATION = Histogram(
    'review_processing_duration_seconds',
    'End-to-end review processing duration',
    ['study_type']
)

CHECKLIST_ITEMS_EVALUATED = Counter(
    'review_checklist_items_evaluated_total',
    'Total number of checklist items evaluated',
    ['checklist', 'severity']
)

ISSUES_FOUND = Counter(
    'review_issues_found_total',
    'Total number of issues found',
    ['severity']
)


class MetricsMiddleware(BaseHTTPMiddleware):
    """Middleware to track request metrics"""

    async def dispatch(self, request: Request, call_next):
        """Track request duration and count"""
        method = request.method
        path = request.url.path

        # Skip metrics endpoint itself
        if path == "/metrics":
            return await call_next(request)

        # Start timer
        start_time = time.time()

        # Process request
        response = await call_next(request)

        # Record metrics
        duration = time.time() - start_time
        status = str(response.status_code)

        REQUEST_DURATION.labels(method=method, endpoint=path).observe(duration)

        return response


def setup_metrics(app: FastAPI):
    """Setup Prometheus metrics for FastAPI app"""
    # Add middleware
    app.add_middleware(MetricsMiddleware)

    # Add metrics endpoint
    @app.get("/metrics")
    async def metrics():
        """Prometheus metrics endpoint"""
        return Response(
            content=generate_latest(),
            media_type=CONTENT_TYPE_LATEST
        )


# Utility functions for tracking LLM metrics