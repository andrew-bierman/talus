# <img src="ui/talus.svg" alt="" width="34" height="34" align="top"> Talus

[![Latest release](https://img.shields.io/github/v/release/andrew-bierman/talus)](https://github.com/andrew-bierman/talus/releases/latest)
[![License: Apache-2.0](https://img.shields.io/badge/license-Apache_2.0-334155)](LICENSE)

Talus delivers fast offline topographic maps, 3D terrain, place search, and backcountry routing for overlanding and field travel—no cell service or cloud accounts required. Run a single self-hosted server on your rig's Wi-Fi, open the web app in any browser, or sync offline trip packs directly to the native iPhone, iPad, Mac, and Android apps before heading off-grid.

![Talus map view](docs/assets/framed/impeccable-daylight-map.png)

| Offline 3D terrain, Queenstown NZ | Phone web app |
| --- | --- |
| ![3D terrain](docs/assets/framed/terrain-3d-queenstown.png) | <img src="docs/assets/framed/impeccable-mobile.png" width="220" alt="Talus on a phone"> |

## What it does

- Offline vector maps, hillshade, contours, and 3D terrain for any region you prepare.
- Local place search and optional 4x4 routing with multi-stop legs.
- Waypoints, GPX tracks, manuals, and notes, exportable as one GPX file.
- Optional [local assistant](docs/assistant.md): ask a Gemma 4 model on the rig about places, GPX tracks, and field notes. Off by default.
- Trip packs: cut a map and search index for a bounding box or GPX route, download and verify it, then go offline.
- Native apps for iOS 18+, macOS 15+, and Android that pair over local Wi-Fi.

## Try it

Needs Go 1.27.4+, Bun 1.4.5+, and `curl`.

```sh
bun install --frozen-lockfile --ignore-scripts
bun run build
scripts/demo.sh     # downloads a 6.6 MB Florence sample
./talus serve
```

Open `http://127.0.0.1:8090`. After the import, it runs with no internet.

Prepare your own region with `scripts/prepare-region.sh --region <preset> --out <dir>` (or `--region custom --bbox <w,s,e,n>`; see [regional preparation](docs/regional-prep.md)). For Docker Compose with optional routing and reference services, see [field deployment](docs/field-deployment.md).

## Docs

[Architecture](docs/architecture.md) · [Roadmap](ROADMAP.md) · [Regional prep](docs/regional-prep.md) · [Trip packs](docs/trip-pack.md) · [Field deployment](docs/field-deployment.md) · [Local assistant](docs/assistant.md) · [Security](SECURITY.md) · [Contributing](CONTRIBUTING.md) · [Changelog](CHANGELOG.md)

## License

Licensed under [Apache-2.0](LICENSE). Map data keeps its source licenses; see [NOTICE](NOTICE).
