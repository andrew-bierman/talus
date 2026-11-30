FROM node:22-alpine AS assets
WORKDIR /src
COPY package.json package-lock.json turbo.json ./
COPY packages/web-assets/package.json packages/web-assets/package.json
RUN npm ci --ignore-scripts
COPY ui ui
COPY packages/web-assets/assets.mjs packages/web-assets/assets.mjs
RUN npm run assets

FROM golang:1.27-alpine AS build
WORKDIR /src
COPY go.mod go.sum ./
RUN go mod download
COPY main.go overlays.go api.go pack.go ./
COPY internal/places/places.go internal/places/places.go
COPY --from=assets /src/ui /src/ui
RUN CGO_ENABLED=0 go build -trimpath -o /fieldlibrary .

FROM scratch
COPY --from=build /fieldlibrary /fieldlibrary
COPY --from=assets /src/ui/vendor/MapLibre-LICENSE.txt /licenses/
COPY LICENSE licenses /licenses/
USER 65532:65532
EXPOSE 8090
ENTRYPOINT ["/fieldlibrary", "serve", "-listen", ":8090", "-library", "/library"]
