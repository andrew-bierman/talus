FROM oven/bun:1.4.5-alpine AS assets
WORKDIR /src
COPY package.json bun.lock bunfig.toml turbo.json ./
COPY packages/web-assets/package.json packages/web-assets/package.json
COPY apps/web/package.json apps/web/package.json
RUN bun install --frozen-lockfile --ignore-scripts
COPY ui ui
COPY packages/web-assets/assets.mjs packages/web-assets/assets.mjs
COPY apps/web apps/web
RUN bun run assets && bun run --cwd apps/web build

FROM golang:1.27.4-alpine AS build
WORKDIR /src
COPY go.mod go.sum ./
RUN go mod download
COPY *.go ./
COPY internal/places/places.go internal/places/places.go
COPY --from=assets /src/ui /src/ui
RUN CGO_ENABLED=0 go build -trimpath -o /talus .

FROM scratch
COPY --from=build /talus /talus
COPY --from=assets /src/ui/vendor/MapLibre-LICENSE.txt /licenses/
COPY LICENSE licenses /licenses/
USER 65532:65532
EXPOSE 8090
ENTRYPOINT ["/talus", "serve", "-listen", ":8090", "-library", "/library"]
