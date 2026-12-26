import Foundation
import Testing
@testable import TalusPackCore

@Suite("GPX import")
struct GPXImportTests {
    private let directory = FileManager.default.temporaryDirectory
        .appendingPathComponent("talus-import-\(UUID().uuidString)", isDirectory: true)

    private var tracks: GPXTrackStore { GPXTrackStore(directoryURL: directory.appendingPathComponent("Tracks")) }
    private var waypoints: FieldWaypointStore { FieldWaypointStore(directoryURL: directory) }

    private func read(_ xml: String, taken: Set<String> = []) throws -> GPXImport {
        try GPXImport(data: Data(xml.utf8), fileName: "Trip.gpx", takenNames: taken)
    }

    private func gpx(_ body: String) -> String {
        #"<gpx xmlns="http://www.topografix.com/GPX/1/1" version="1.1">\#(body)</gpx>"#
    }

    @Test("Tracks, routes and waypoints are saved separately, without lines across gaps")
    func savesEverythingApart() async throws {
        defer { try? FileManager.default.removeItem(at: directory) }
        let file = try read(gpx("""
        <metadata><name>Weekend</name><author><name>Someone</name></author></metadata>
        <wpt lat="39.1" lon="-106.1"><ele>3000</ele><name>Spring</name><desc>Runs in May</desc><type>water</type></wpt>
        <wpt lat="39.2" lon="-106.2"><type>Camp</type></wpt>
        <wpt lat="39.3" lon="-106.3"><name>Gate</name></wpt>
        <trk><name>Loop</name><extensions><x:line xmlns:x="urn:x"><x:name>Wrong</x:name></x:line></extensions>
          <trkseg><trkpt lat="39.00" lon="-106"><ele>10</ele></trkpt><trkpt lat="39.01" lon="-106"><ele>20</ele></trkpt></trkseg>
          <trkseg/>
          <trkseg><trkpt lat="39.50" lon="-106"><ele>900</ele></trkpt><trkpt lat="39.51" lon="-106"><ele>905</ele></trkpt></trkseg>
        </trk>
        <rte><name>Way in</name><rtept lat="39.0" lon="-106"><name>Turn</name></rtept><rtept lat="39.1" lon="-106"/></rte>
        """))
        #expect(try await tracks.listTracks().isEmpty)
        #expect(file.summary == "2 tracks and 3 waypoints")

        try await file.save(tracks: tracks, waypoints: waypoints)
        let saved = try await tracks.listTracks()
        #expect(Set(saved.map(\.name)) == ["Loop", "Way in"])
        let loop = try #require(saved.first { $0.name == "Loop" })
        #expect(loop.segments.map(\.count) == [2, 2])
        #expect(abs(loop.distanceMeters - 2 * 1_111.95) < 1)
        #expect(loop.distanceMeters == file.tracks[0].distanceMeters)
        #expect(loop.ascentMeters == 15)
        let pins = try await waypoints.listWaypoints()
        #expect(Set(pins.map(\.name)) == ["Spring", "Waypoint 39.2000, -106.2000", "Gate"])
        let spring = try #require(pins.first { $0.name == "Spring" })
        #expect(spring.category == .water)
        #expect(spring.notes == "Runs in May")
        #expect(spring.elevationMeters == 3_000)
    }

    @Test("Unnamed and repeated lines get names of their own")
    func namesAreUnique() throws {
        let line = #"<trkseg><trkpt lat="1" lon="2"/></trkseg>"#
        let named = "<trk>\(line)</trk><trk>\(line)</trk><trk><name> Old \n pass </name>\(line)</trk><rte><rtept lat=\"1\" lon=\"2\"/></rte>"
        #expect(try read(gpx(named), taken: ["Old pass"]).tracks.map(\.name) == ["Trip", "Trip (2)", "Old pass (2)", "Trip (3)"])
        let others = "<metadata><author><name>Someone</name></author></metadata><trk><extensions><name>Wrong</name></extensions>\(line)</trk>"
        #expect(try read(gpx(others)).tracks.map(\.name) == ["Trip"])
        #expect(try read(gpx("<trk>\(line)</trk>")).summary == "1 track")
        #expect(try read(gpx("<name>Weekend</name>\(named)")).tracks.map(\.name).prefix(2) == ["Weekend", "Weekend (2)"])
    }

    @Test("A waypoint without a time is dated by its import, and one with a time keeps it")
    func datesWaypoints() throws {
        let file = try read(gpx(#"<wpt lat="1" lon="2"/><wpt lat="1" lon="3"><time>2020-05-01T10:00:00Z</time></wpt>"#))
        #expect(try #require(file.waypoints.first).createdAt.timeIntervalSinceNow > -60)
        #expect(file.waypoints.last?.createdAt == ISO8601DateFormatter().date(from: "2020-05-01T10:00:00Z"))
    }

    @Test("A name of any length is cut, so that hundreds of lines can share it")
    func cutsLongNames() throws {
        let long = String(repeating: "Ridge ", count: 100_000)
        let line = #"<trk><trkseg><trkpt lat="1" lon="2"/></trkseg></trk>"#
        let names = try read(gpx("<name>\(long)</name>\(line)\(line)")).tracks.map(\.name)
        #expect(names.map { $0.utf8.count <= 4_100 } == [true, true])
        #expect(names.allSatisfy { $0.hasPrefix("Ridge Ridge") })
    }

    @Test("Every refusal says why")
    func refusals() throws {
        defer { try? FileManager.default.removeItem(at: directory) }
        func refusal(_ xml: String) -> String? {
            do {
                _ = try read(xml)
                return nil
            } catch {
                return error.localizedDescription
            }
        }
        let damaged = "This file is damaged or is not a GPX file."
        #expect(refusal("") == "That file is empty.")
        #expect(refusal("<gpx><trk>") == damaged)
        #expect(refusal(String(gpx(#"<rte><rtept lat="1" lon="2"/></rte>"#).dropLast(6))) == damaged)
        #expect(refusal("%PDF-1.7") == damaged)
        #expect(refusal("<kml><gpx/></kml>") == damaged)
        #expect(refusal(gpx(#"<wpt lat="91" lon="0"/>"#)) == damaged)
        #expect(refusal(gpx(#"<trk><trkseg><trkpt lat="1"/></trkseg></trk>"#)) == damaged)
        #expect(refusal(gpx("<trk><name>Empty</name><trkseg/></trk>")) == "This GPX file has no tracks, routes or waypoints.")
        #expect(refusal(gpx(String(repeating: #"<wpt lat="1" lon="2"/>"#, count: 5_001)))
            == "This GPX file has more than 5,000 waypoints.")
        #expect(refusal(gpx(String(repeating: #"<trk><trkseg><trkpt lat="1" lon="2"/></trkseg></trk>"#, count: 501)))
            == "This GPX file has more than 500 tracks and routes.")
        #expect(refusal(gpx("<rte>" + String(repeating: #"<rtept lat="1" lon="2"/>"#, count: 250_001) + "</rte>"))
            == "This GPX file has more than 250,000 points.")
        let entity = #"<!DOCTYPE gpx [<!ENTITY a "aaaa">]>"#
        #expect(refusal(entity + gpx("<trk><name>&a;</name><trkseg><trkpt lat=\"1\" lon=\"2\"/></trkseg></trk>")) == damaged)
        let external = #"<!DOCTYPE gpx [<!ENTITY a SYSTEM "file:///etc/hostname">]>"#
        #expect(refusal(external + gpx("<trk><name>&a;</name><trkseg><trkpt lat=\"1\" lon=\"2\"/></trkseg></trk>")) == damaged)

        let line = #"<rte><rtept lat="1" lon="2"/></rte>"#
        #expect(refusal("<!-- <gpx -->" + entity + gpx(line)) == damaged)
        #expect(throws: GPXImportError.unreadable) { try GPXImport(contentsOf: directory.appendingPathComponent("none.gpx")) }
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        let wide = directory.appendingPathComponent("wide.gpx")
        try #require((entity + gpx(line)).data(using: .utf16)).write(to: wide)
        #expect(throws: GPXImportError.damaged) { try GPXImport(contentsOf: wide) }
        try #require(gpx(line).data(using: .utf16)).write(to: wide)
        #expect(try GPXImport(contentsOf: wide).summary == "1 track")
        let large = directory.appendingPathComponent("large.gpx")
        #expect(FileManager.default.createFile(atPath: large.path, contents: nil))
        let handle = try FileHandle(forWritingTo: large)
        try handle.truncate(atOffset: UInt64(GPXImport.maxBytes + 1))
        try handle.close()
        #expect(throws: GPXImportError.tooLarge) { try GPXImport(contentsOf: large) }
    }

    @Test("A failure while saving leaves nothing of the import behind", arguments: ["waypoints", "second track"])
    func failedSaveIsUndone(_ failing: String) async throws {
        defer { try? FileManager.default.removeItem(at: directory) }
        let line = #"<trk><trkseg><trkpt lat="1" lon="2"/></trkseg></trk>"#
        try await read(gpx(line), taken: ["Trip"]).save(tracks: tracks, waypoints: waypoints)
        let file = try read(gpx(#"<wpt lat="1" lon="2"/>\#(line)\#(line)"#), taken: ["Trip (2)"])
        // A folder with something in it cannot be replaced by a file.
        let blocked = failing == "waypoints" ? await waypoints.waypointsFileURL : await tracks.trackFileURL(id: file.tracks[1].id)
        try FileManager.default.createDirectory(at: blocked.appendingPathComponent("x"), withIntermediateDirectories: true)

        await #expect(throws: (any Error).self) { try await file.save(tracks: tracks, waypoints: waypoints) }
        #expect(try await tracks.listTracks().map(\.name) == ["Trip (2)"])
        try FileManager.default.removeItem(at: blocked)
        #expect(try await waypoints.listWaypoints().isEmpty)
    }
}
