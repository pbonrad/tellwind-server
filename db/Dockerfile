# Official Postgres image + PostGIS from the PGDG apt repository it already ships with.
# Multi-arch (amd64/arm64), unlike postgis/postgis.
ARG PG_MAJOR=17
FROM postgres:${PG_MAJOR}-bookworm
ARG PG_MAJOR
RUN apt-get update \
 && apt-get install -y --no-install-recommends "postgresql-${PG_MAJOR}-postgis-3" \
 && rm -rf /var/lib/apt/lists/*
