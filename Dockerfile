# Loamium を 1 つのコンテナで動かす。使い方は DEPLOY.md
#
#   docker build -t loamium .
#   docker build -t loamium --build-arg WITH_CHROMIUM=1 .   PDF の書き出しも使う (400MB ほど大きくなる)

FROM oven/bun:1.4.0-slim AS bun

FROM node:22-bookworm-slim AS builder
RUN apt-get update && apt-get install -y --no-install-recommends make && rm -rf /var/lib/apt/lists/*
COPY --from=bun /usr/local/bin/bun /usr/local/bin/bun
WORKDIR /app
# 依存は package.json が変わったときだけ入れ直す
COPY package.json package-lock.json ./
COPY packages/shared/package.json packages/shared/
COPY packages/features/package.json packages/features/
COPY packages/server/package.json packages/server/
COPY packages/ui/package.json packages/ui/
COPY packages/cli/package.json packages/cli/
RUN npm ci
COPY . .
# 画面と /api/health に出す版。リリースではタグの名前
ARG LOAMIUM_VERSION=""
RUN LOAMIUM_VERSION="$LOAMIUM_VERSION" make build

FROM debian:bookworm-slim
# git と ssh は同期に使う
RUN apt-get update \
  && apt-get install -y --no-install-recommends ca-certificates git openssh-client tzdata \
  && rm -rf /var/lib/apt/lists/* \
  && useradd --uid 1000 --create-home loamium \
  && chmod 777 /home/loamium \
  && install -d -o loamium -g loamium /vault
# コンテナの中では Chromium 自身の囲いが作れないので外す。開くのは自分のノートだけで、通信も止めてある
ARG WITH_CHROMIUM=""
RUN if [ -n "$WITH_CHROMIUM" ]; then \
    apt-get update \
    && apt-get install -y --no-install-recommends chromium fonts-noto-cjk \
    && rm -rf /var/lib/apt/lists/* \
    && echo 'export CHROMIUM_FLAGS="$CHROMIUM_FLAGS --no-sandbox"' > /etc/chromium.d/in-container; \
  fi
COPY --from=builder /app/dist/loamium-server /app/dist/loamium /opt/loamium/
COPY --from=builder /app/dist/ui /opt/loamium/ui
RUN ln -s /opt/loamium/loamium /usr/local/bin/loamium
# ほかの番号 (--user) で動かしても、書ける HOME があるようにする
ENV HOME=/home/loamium
ENV LOAMIUM_VAULT=/vault LOAMIUM_HOST=0.0.0.0 PORT=3000 LOAMIUM_URL=http://127.0.0.1:3000
USER loamium
VOLUME ["/vault"]
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s CMD ["loamium", "health"]
CMD ["/opt/loamium/loamium-server"]
