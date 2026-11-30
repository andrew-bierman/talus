FROM node:22-alpine AS assets
WORKDIR /src
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts
COPY ui ui
COPY scripts/assets.mjs scripts/assets.mjs
RUN npm run assets

FROM golang:1.26-alpine AS build
WORKDIR /src
COPY go.mod main.go overlays.go ./
RUN CGO_ENABLED=0 go build -trimpath -o /fieldlibrary .

FROM scratch
COPY --from=build /fieldlibrary /fieldlibrary
COPY --from=assets /src/ui /ui
COPY LICENSE licenses /licenses/
USER 65532:65532
EXPOSE 8090
ENTRYPOINT ["/fieldlibrary", "serve", "-listen", ":8090", "-library", "/library", "-web", "/ui"]
