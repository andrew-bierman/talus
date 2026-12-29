import Foundation
import Testing
@testable import TalusPackCore

@Suite("BoundingBox")
struct BoundingBoxTests {
    @Test("Parses valid strings, computes centers/spans, and checks containment")
    func parseAndGeometryHelpers() throws {
        let box = try BoundingBox.parse("-107.0,38.5,-106.0,39.5")
        #expect(box.coordinates == [-107.0, 38.5, -106.0, 39.5])
        #expect(box.queryValue == "-107.0,38.5,-106.0,39.5")
        #expect(box.centerLongitude == -106.5)
        #expect(box.centerLatitude == 39.0)
        #expect(box.longitudeSpan == 1.0)
        #expect(box.latitudeSpan == 1.0)

        #expect(box.contains(longitude: -106.5, latitude: 39.0))
        #expect(box.contains(longitude: -107.0, latitude: 38.5))
        #expect(!box.contains(longitude: -107.1, latitude: 39.0))
        #expect(!box.contains(longitude: -106.5, latitude: 39.6))

        let pointBox = try BoundingBox(west: -106.0, south: 39.0, east: -106.0, north: 39.0)
        #expect(pointBox.longitudeSpan == 0.0001)
        #expect(pointBox.latitudeSpan == 0.0001)
    }

    @Test("Rejects invalid parse inputs and out-of-range or inverted coordinates")
    func rejectsInvalidInputs() {
        for bad in ["", "1,2,3", "1,2,3,4,5", "a,2,3,4", "-181,0,0,10", "10,0,-10,10", "0,50,10,40"] {
            #expect(throws: PackError.self) {
                _ = try BoundingBox.parse(bad)
            }
        }
        #expect(throws: PackError.self) {
            _ = try BoundingBox(coordinates: [1, 2, 3])
        }
        #expect(throws: PackError.self) {
            _ = try BoundingBox(west: .nan, south: 0, east: 1, north: 1)
        }
    }

    @Test("Codable round-trips valid arrays and rejects wrong-length or invalid arrays")
    func codableValidation() throws {
        let box = try BoundingBox(west: -106.5, south: 39.1, east: -106.1, north: 39.4)
        let data = try JSONEncoder().encode(box)
        let decoded = try JSONDecoder().decode(BoundingBox.self, from: data)
        #expect(decoded == box)

        for badJSON in ["[1,2,3]", "[1,2,3,4,5]", "[10,0,-10,10]"] {
            #expect(throws: DecodingError.self) {
                _ = try JSONDecoder().decode(BoundingBox.self, from: Data(badJSON.utf8))
            }
        }
    }
}
