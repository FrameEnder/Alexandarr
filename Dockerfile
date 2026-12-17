FROM node:22-slim AS ui
WORKDIR /src/ui
COPY ui/package.json ui/package-lock.json ./
RUN npm ci
COPY ui/ ./
RUN npm run build

FROM rust:1-slim-trixie AS server
RUN apt-get update && apt-get install -y --no-install-recommends gcc libc6-dev && rm -rf /var/lib/apt/lists/*
WORKDIR /src/server
COPY server/Cargo.toml server/Cargo.lock ./
# Build the dependencies on their own first, so a code change doesn't rebuild them.
RUN mkdir -p src ../ui/dist && echo 'fn main() {}' > src/main.rs && cargo build --release --locked && rm -rf src
COPY server/src src
COPY --from=ui /src/ui/dist ../ui/dist
ARG VERSION=0.1.0
RUN sed -i "0,/^version = .*/s//version = \"$VERSION\"/" Cargo.toml && touch src/main.rs && cargo build --release

FROM debian:trixie-slim
COPY --from=server /src/server/target/release/alexandarr /usr/local/bin/alexandarr
ENV ALEXANDARR_DATA=/data ALEXANDARR_LIBRARY=/library
VOLUME ["/data", "/library"]
EXPOSE 7667
HEALTHCHECK --interval=30s --timeout=6s --start-period=15s CMD ["alexandarr", "healthcheck"]
ENTRYPOINT ["alexandarr"]
