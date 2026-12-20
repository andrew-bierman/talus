import Foundation
import Testing
@testable import TalusPackCore

@Suite("Manifest & OpenAPI Contract Tests")
struct ManifestAndOpenAPITests {
    private static let leadvilleManifestJSON = """
    {
      "version": 1,
      "map": {
        "id": "299a834d56199013543687ab93f44ac3df0b245fc436e141378b4af1b31a7999",
        "title": "Leadville, Colorado",
        "source": "https://build.protomaps.com/20261129.pmtiles",
        "attribution": "© OpenStreetMap contributors · Protomaps",
        "license": "ODbL-1.0",
        "bytes": 2920747,
        "sha256": "299a834d56199013543687ab93f44ac3df0b245fc436e141378b4af1b31a7999",
        "bounds": [-106.55, 39.13, -106.14, 39.4]
      },
      "files": [
        {
          "name": "map.pmtiles",
          "bytes": 2920747,
          "sha256": "299a834d56199013543687ab93f44ac3df0b245fc436e141378b4af1b31a7999"
        },
        {
          "name": "search.sqlite",
          "bytes": 69632,
          "sha256": "459c75b4846ea369baa1da3bbaa6ed8e3f254f48fe595be5de57b90461b75a9a"
        }
      ],
      "places": {
        "count": 133,
        "source": "https://download.geofabrik.de/north-america/us/colorado.html",
        "license": "ODbL-1.0",
        "attribution": "© OpenStreetMap contributors"
      }
    }
    """

    @Test("Decodes valid Leadville trip pack v1 manifest")
    func decodeValidLeadvilleManifest() throws {
        let manifest = try TripPackManifest.decode(from: Data(Self.leadvilleManifestJSON.utf8))
        #expect(manifest.version == 1)
        #expect(manifest.map.title == "Leadville, Colorado")
        #expect(manifest.totalBytes == 2_920_747 + 69_632)
        #expect(manifest.places.count == 133)
        #expect(manifest.mapFile.etag == "\"299a834d56199013543687ab93f44ac3df0b245fc436e141378b4af1b31a7999\"")
        let bounds = try #require(manifest.map.bounds)
        let expectedBounds = try BoundingBox(west: -106.55, south: 39.13, east: -106.14, north: 39.4)
        #expect(bounds == expectedBounds)
        #expect(bounds.contains(longitude: -106.2925, latitude: 39.2508))
    }

    @Test("Rejects path traversal and unexpected filenames before touching disk")
    func rejectUnsafeFilenames() {
        let escaped = Self.leadvilleManifestJSON.replacingOccurrences(of: "\"search.sqlite\"", with: "\"../escape\"")
        #expect(throws: PackError.self) {
            try TripPackManifest.decode(from: Data(escaped.utf8))
        }
    }

    @Test("Rejects manifests exceeding 64 KiB")
    func rejectOversizedManifest() {
        let oversized = Data(repeating: UInt8(ascii: " "), count: TripPackConstants.maxManifestBytes + 1)
        #expect(throws: PackError.manifestTooLarge) {
            try TripPackManifest.decode(from: oversized)
        }
    }

    @Test("Rejects GeoJSON format, digest mismatch, and invalid bounds")
    func rejectInvalidManifestInvariants() {
        let geojsonBasemap = Self.leadvilleManifestJSON.replacingOccurrences(
            of: "\"title\": \"Leadville, Colorado\",",
            with: "\"format\": \"geojson\", \"title\": \"Leadville, Colorado\","
        )
        #expect(throws: PackError.self) {
            try TripPackManifest.decode(from: Data(geojsonBasemap.utf8))
        }

        let upperDigest = Self.leadvilleManifestJSON.replacingOccurrences(
            of: "299a834d56199013543687ab93f44ac3df0b245fc436e141378b4af1b31a7999",
            with: "299A834D56199013543687AB93F44AC3DF0B245FC436E141378B4AF1B31A7999"
        )
        #expect(throws: PackError.self) {
            try TripPackManifest.decode(from: Data(upperDigest.utf8))
        }

        let invertedBounds = Self.leadvilleManifestJSON.replacingOccurrences(
            of: "[-106.55, 39.13, -106.14, 39.4]",
            with: "[-106.14, 39.13, -106.55, 39.4]"
        )
        #expect(throws: PackError.self) {
            try TripPackManifest.decode(from: Data(invertedBounds.utf8))
        }
    }

    @Test("Parses PMTiles v3 binary header and validates bounds")
    func parsePMTilesV3Header() throws {
        var header = Data(repeating: 0, count: 127)
        header.replaceSubrange(0..<7, with: Data("PMTiles".utf8))
        header[7] = 3
        header[99] = 1
        header[100] = 0
        header[101] = 14

        func writeInt32LE(_ value: Int32, at index: Int) {
            let bits = UInt32(bitPattern: value).littleEndian
            withUnsafeBytes(of: bits) { raw in
                header.replaceSubrange(index..<(index + 4), with: raw)
            }
        }

        writeInt32LE(-1_065_500_000, at: 102)
        writeInt32LE(391_300_000, at: 106)
        writeInt32LE(-1_061_400_000, at: 110)
        writeInt32LE(394_000_000, at: 114)

        let parsed = try PMTilesHeader.parse(header: header, archiveSize: 2_920_747)
        #expect(parsed.specVersion == 3)
        #expect(parsed.tileType == .mvt)
        #expect(parsed.minZoom == 0)
        #expect(parsed.maxZoom == 14)
        let expectedBounds = try BoundingBox(west: -106.55, south: 39.13, east: -106.14, north: 39.4)
        #expect(parsed.bounds == expectedBounds)
    }

    @Test("TalusAPIClient decodes /health, /api/library, and 503 RFC 9457 ProblemDetails")
    func openAPIClientContractParity() async throws {
        let transport = StaticOpenAPITransport()
        let client = try TalusAPIClient(rigAddress: "http://talus.local:8090/trip-pack/manifest.json", transport: transport)
        #expect(client.baseURL.absoluteString == "http://talus.local:8090")

        let health = try await client.getHealth()
        #expect(health.isReady)

        let library = try await client.getLibrary()
        #expect(library.entries.count == 1)
        #expect(library.entries[0].title == "Leadville, Colorado")
        let packURL = try #require(library.tripPackManifestURL(relativeTo: client.baseURL))
        #expect(packURL.absoluteString == "http://talus.local:8090/trip-pack/manifest.json")

        let failingClient = try TalusAPIClient(
            rigAddress: "http://offline-rig.local:8090",
            transport: StaticOpenAPITransport(simulateUnavailable: true)
        )
        await #expect(throws: TalusAPIError.self) {
            _ = try await failingClient.getLibrary()
        }
    }
}

private struct StaticOpenAPITransport: HTTPTransport {
    var simulateUnavailable = false

    func data(for request: HTTPRequest) async throws -> (Data, HTTPResponseMeta) {
        if simulateUnavailable {
            let problem = """
            {
              "type": "about:blank",
              "title": "Service Unavailable",
              "status": 503,
              "detail": "Library unavailable"
            }
            """
            return (
                Data(problem.utf8),
                HTTPResponseMeta(statusCode: 503, headers: ["Content-Type": "application/problem+json"])
            )
        }
        switch request.url.path {
        case "/health":
            let body = Data("{\"status\":\"ready\"}".utf8)
            return (body, HTTPResponseMeta(statusCode: 200, headers: ["Cache-Control": "no-store"]))
        case "/api/library":
            let body = Data("""
            {
              "entries": [
                {
                  "id": "299a834d56199013543687ab93f44ac3df0b245fc436e141378b4af1b31a7999",
                  "title": "Leadville, Colorado",
                  "source": "https://build.protomaps.com/20261129.pmtiles",
                  "attribution": "© OpenStreetMap contributors · Protomaps",
                  "license": "ODbL-1.0",
                  "bytes": 2920747,
                  "sha256": "299a834d56199013543687ab93f44ac3df0b245fc436e141378b4af1b31a7999",
                  "bounds": [-106.55, 39.13, -106.14, 39.4]
                }
              ],
              "unavailable": null,
              "services": {
                "PACK": "/trip-pack/manifest.json",
                "ROUTING": "http://127.0.0.1:8002"
              }
            }
            """.utf8)
            return (body, HTTPResponseMeta(statusCode: 200, headers: ["Cache-Control": "no-store"]))
        default:
            return (Data(), HTTPResponseMeta(statusCode: 404))
        }
    }

    func downloadStream(
        for request: HTTPRequest,
        onResponse: @Sendable (HTTPResponseMeta) throws -> Void,
        onChunk: @Sendable (Data) throws -> Void
    ) async throws {
        let (body, meta) = try await data(for: request)
        try onResponse(meta)
        if !body.isEmpty {
            try onChunk(body)
        }
    }
}
