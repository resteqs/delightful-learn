FROM python:3.12-slim

RUN pip install --no-cache-dir uv \
    && useradd -m -u 1000 app \
    && mkdir /app && chown app:app /app

WORKDIR /app
COPY --chown=app:app pyproject.toml uv.lock README.md ./
COPY --chown=app:app course_lib ./course_lib
COPY --chown=app:app courses ./courses

USER app
RUN uv sync --frozen --no-dev

ENV HOST=0.0.0.0
ENV PORT=8787
EXPOSE 8787

CMD ["uv", "run", "--no-sync", "rl-studio", "--host", "0.0.0.0", "--port", "8787", "--no-browser"]
