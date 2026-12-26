import Foundation
import Testing
@testable import TalusPackCore

/// Runs the cases in `tests/fixtures/follow-cases.json`, which hold nothing specific to Apple devices.
@Suite("Line follower")
struct LineFollowerTests {
    struct Fixture: Decodable {
        let origin: [Double]
        let toleranceMeters: Double
        let cases: [Case]
    }

    struct Case: Decodable, Sendable, CustomTestStringConvertible {
        let name: String
        let origin: [Double]?
        let reversed: Bool?
        let segments: [[[Double]]]
        let steps: [Step]
        var testDescription: String { name }
    }

    struct Step: Decodable {
        let at: [Double]
        let accuracy: Double?
        let turnRound: Bool?
        let restart: Bool?
        let expect: Expect
    }

    struct Expect: Decodable {
        let state: String
        let left: Double?
        let off: Double?
        let bearing: Double?
    }

    static let fixture: Fixture = {
        let repository = (0..<5).reduce(URL(fileURLWithPath: #filePath)) { url, _ in url.deletingLastPathComponent() }
        let file = repository.appendingPathComponent("tests/fixtures/follow-cases.json")
        do {
            return try JSONDecoder().decode(Fixture.self, from: Data(contentsOf: file))
        } catch {
            fatalError("Could not read \(file.path): \(error)")
        }
    }()

    @Test("Every shared case gives the expected readout", arguments: fixture.cases)
    func sharedCase(_ item: Case) throws {
        let origin = item.origin ?? Self.fixture.origin
        let line = try #require(FollowLine(segments: item.segments.map { $0.map { Self.place($0, from: origin) } }))
        #expect(!item.steps.isEmpty)
        var reversed = item.reversed
        var readout: FollowReadout?
        var resumeAt: Double?
        for (index, step) in item.steps.enumerated() {
            let fix = Self.place(step.at, from: origin)
            if step.turnRound == true {
                reversed = !(try #require(reversed))
                readout = readout?.turnedRound()
            }
            if step.restart == true {
                resumeAt = try #require(readout).furthest
                readout = nil
            }
            let direction = reversed ?? line.startsNearerItsEnd(from: fix)
            reversed = direction
            let actual = line.follow(
                fix, accuracyMeters: step.accuracy ?? 0, reversed: direction, previous: readout, resumeAt: resumeAt
            )
            readout = actual
            let state = try #require(["on": FollowState.onLine, "off": .offLine, "arrived": .arrived][step.expect.state])
            #expect(actual.state == state, "step \(index + 1): \(actual)")
            for (expected, value) in [
                (step.expect.left, actual.metersLeft),
                (step.expect.off, actual.metersToLine),
                (step.expect.bearing, step.expect.bearing == 0 && actual.bearingToLine > 180
                    ? actual.bearingToLine - 360 : actual.bearingToLine),
            ] {
                guard let expected else { continue }
                #expect(abs(value - expected) <= Self.fixture.toleranceMeters, "step \(index + 1): \(actual)")
            }
        }
    }

    @Test("A long line is followed quickly, and a line without points is no line")
    func longLine() throws {
        #expect(FollowLine(segments: [[], []]) == nil)
        let points = (0..<50_000).map { GeoCoordinate(latitude: 10 + Double($0) / 25_000, longitude: 20) }
        let line = try #require(FollowLine(segments: [points]))
        var readout: FollowReadout?
        let elapsed = ContinuousClock().measure {
            for point in points.prefix(1_000) {
                readout = line.follow(point, accuracyMeters: 0, reversed: false, previous: readout)
            }
        }
        #expect(readout?.state == .onLine)
        #expect(elapsed < .seconds(10))
    }

    private static func place(_ meters: [Double], from origin: [Double]) -> GeoCoordinate {
        let latitude = origin[0] + meters[1] / GeoMath.earthMeanRadiusMeters * 180 / .pi
        let longitude = origin[1]
            + meters[0] / GeoMath.earthMeanRadiusMeters / cos(origin[0] * .pi / 180) * 180 / .pi
        return GeoCoordinate(latitude: latitude, longitude: longitude > 180 ? longitude - 360 : longitude)
    }
}
