# syntax=docker/dockerfile:1
FROM python:3.12.16-slim-trixie
COPY --from=ghcr.io/astral-sh/uv:0.12.13 /uv /usr/local/bin/uv
# Open CASCADE needs a few X and GL libraries at import time even without a display.
RUN apt-get update && apt-get install -y --no-install-recommends libgl1 libegl1 libxrender1 libfontconfig1 \
    && rm -rf /var/lib/apt/lists/* && useradd -r -u 1001 -m compair
WORKDIR /app
COPY requirements.lock .
RUN --mount=type=cache,target=/root/.cache/uv uv pip install --system --no-deps -r requirements.lock
COPY pyproject.toml .
COPY compair_geom compair_geom
RUN uv pip install --system --no-deps .
USER compair
ENV COMPAIR_BREP_CACHE=/tmp/brep-cache
EXPOSE 9101
ENTRYPOINT ["compair-geom"]
CMD ["worker"]
