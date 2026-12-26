import Foundation
import Testing
@testable import TalusPackCore

@Suite("Following a track")
struct FollowingTests {
    /// A track north along one meridian. Each point is about 111 m from the last.
    private func track(_ count: Int) throws -> GPXTrack {
        try GPXTrack(id: "line", name: "Ridge", startedAt: .init(timeIntervalSince1970: 0), points: (0..<count).map {
            try GPXTrackPoint(latitude: 39 + Double($0) / 1_000, longitude: -106)
        })
    }

    private func place(_ latitude: Double, _ longitude: Double = -106) -> GeoCoordinate {
        GeoCoordinate(latitude: latitude, longitude: longitude)
    }

    @Test("Says where the person is, and reports leaving the line once")
    func reportsLeavingOnce() throws {
        var following = try #require(Following(track(11)))
        #expect(following.stateText == "Waiting for GPS")
        #expect(following.title == "Ridge")
        following.turnAround()
        #expect(following.reversed == nil)

        var left: [Bool] = []
        left.append(following.move(to: place(39.002), accuracyMeters: 5))
        #expect(following.title == "To the end · Ridge")
        #expect(following.stateText == "On the line")
        #expect(following.detailText(units: .metric) == "890 m left")
        left.append(following.move(to: place(39.002, -106.003), accuracyMeters: 5))
        #expect(following.stateText == "Off the line")
        #expect(following.detailText(units: .metric) == "Line is 259 m E · 890 m left")
        left.append(following.move(to: place(39.002, -106.0035), accuracyMeters: 5))
        left.append(following.move(to: place(39.003), accuracyMeters: 5))
        left.append(following.move(to: place(39.010), accuracyMeters: 5))
        #expect(following.stateText == "You have arrived")
        #expect(following.detailText(units: .metric) == nil)
        #expect(left == [false, true, false, false, false])
    }

    @Test("The way back ignores later points and survives a relaunch")
    func followsBack() throws {
        var recording = try track(6)
        var following = try #require(Following(backAlong: recording))
        #expect(following.title == "To the start · Ridge")
        for index in 6..<20 {
            recording.append(try GPXTrackPoint(latitude: 39.005, longitude: -106 + Double(index) / 100))
        }
        let saved = try JSONEncoder().encode(following.resumption)
        let resumption = try JSONDecoder().decode(Following.Resumption.self, from: saved)
        var resumed = try #require(Following(resumption, tracks: [recording]))
        #expect(resumed.track == following.track)
        #expect(resumed.track.points.count == 6)
        #expect(resumed.title == "To the start · Ridge")

        _ = following.move(to: place(39.005), accuracyMeters: 5)
        _ = resumed.move(to: place(39.005), accuracyMeters: 5)
        #expect(following.readout == resumed.readout)
        #expect(resumed.detailText(units: .metric) == "556 m left")
        resumed.turnAround()
        #expect(resumed.title == "To the end · Ridge")
        #expect(Following(resumption, tracks: []) == nil)
    }

    @Test("A relaunch on the way back of an out-and-back keeps the progress, and a loop can be turned round at its end")
    func keepsTheProgress() throws {
        let out = try track(21).points
        let both = try GPXTrack(id: "both", name: "Both", startedAt: .init(timeIntervalSince1970: 0), points: out + out.reversed())
        var following = try #require(Following(both))
        for latitude in [39.0, 39.005, 39.01, 39.015, 39.02, 39.015, 39.01] {
            _ = following.move(to: place(latitude), accuracyMeters: 5)
        }
        #expect(following.detailText(units: .metric) == "1.11 km left")
        let saved = try JSONEncoder().encode(following.resumption)
        let resumption = try JSONDecoder().decode(Following.Resumption.self, from: saved)
        var resumed = try #require(Following(resumption, tracks: [both]))
        #expect(resumed.resumption == resumption)
        _ = resumed.move(to: place(39.006), accuracyMeters: 5)
        #expect(resumed.detailText(units: .metric) == "667 m left")

        _ = resumed.move(to: place(39.0), accuracyMeters: 5)
        #expect(resumed.stateText == "You have arrived")
        resumed.turnAround()
        _ = resumed.move(to: place(39.0), accuracyMeters: 5)
        #expect(resumed.stateText == "On the line")
    }

    @Test("A track without points cannot be followed")
    func needsPoints() throws {
        #expect(try Following(track(0)) == nil)
    }
}
