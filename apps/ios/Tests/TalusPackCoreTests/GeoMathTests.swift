import Foundation
import Testing
@testable import TalusPackCore

@Suite("GeoMath")
struct GeoMathTests {
    @Test("GeoCoordinate validates bounds and finite elevation")
    func coordinateValidation() {
        #expect(GeoCoordinate(latitude: 0, longitude: 0).isValid)
        #expect(GeoCoordinate(latitude: -90, longitude: -180, elevationMeters: -420.5).isValid)
        #expect(GeoCoordinate(latitude: 90, longitude: 180, elevationMeters: 8848.86).isValid)

        #expect(!GeoCoordinate(latitude: -90.0001, longitude: 0).isValid)
        #expect(!GeoCoordinate(latitude: 90.0001, longitude: 0).isValid)
        #expect(!GeoCoordinate(latitude: 0, longitude: -180.0001).isValid)
        #expect(!GeoCoordinate(latitude: 0, longitude: 180.0001).isValid)
        #expect(!GeoCoordinate(latitude: .nan, longitude: 0).isValid)
        #expect(!GeoCoordinate(latitude: 0, longitude: .infinity).isValid)
        #expect(!GeoCoordinate(latitude: 39.0, longitude: -106.0, elevationMeters: .nan).isValid)
        #expect(!GeoCoordinate(latitude: 39.0, longitude: -106.0, elevationMeters: -.infinity).isValid)
    }

    @Test("DistanceUnitSystem exposes stable IDs and display titles")
    func distanceUnitSystemMetadata() {
        #expect(DistanceUnitSystem.metric.id == "metric")
        #expect(DistanceUnitSystem.imperial.id == "imperial")
        #expect(DistanceUnitSystem.metric.displayTitle == "Metric (km / m)")
        #expect(DistanceUnitSystem.imperial.displayTitle == "Imperial (mi / ft)")
    }

    @Test("Haversine distance handles zero, cardinal, and antipodal coordinates")
    func distanceMeters() {
        let origin = GeoCoordinate(latitude: 39.7392, longitude: -104.9903)
        #expect(GeoMath.distanceMeters(from: origin, to: origin) == 0.0)

        // 1 degree along the equator = pi/180 * R_earth
        let eq0 = GeoCoordinate(latitude: 0.0, longitude: 0.0)
        let eq1 = GeoCoordinate(latitude: 0.0, longitude: 1.0)
        let oneDegEquator = GeoMath.distanceMeters(from: eq0, to: eq1)
        let expectedOneDeg = GeoMath.earthMeanRadiusMeters * (.pi / 180.0)
        #expect(abs(oneDegEquator - expectedOneDeg) < 0.01)

        // Antipodal points should equal pi * R_earth without NaN from rounding past 1.0
        let northPole = GeoCoordinate(latitude: 90.0, longitude: 0.0)
        let southPole = GeoCoordinate(latitude: -90.0, longitude: 0.0)
        let antipodal = GeoMath.distanceMeters(from: northPole, to: southPole)
        #expect(abs(antipodal - (.pi * GeoMath.earthMeanRadiusMeters)) < 0.01)
    }

    @Test("Initial bearing computes cardinal directions and handles identical points")
    func initialBearingDegrees() {
        let center = GeoCoordinate(latitude: 0.0, longitude: 0.0)
        #expect(GeoMath.initialBearingDegrees(from: center, to: center) == 0.0)

        let north = GeoCoordinate(latitude: 1.0, longitude: 0.0)
        let east = GeoCoordinate(latitude: 0.0, longitude: 1.0)
        let south = GeoCoordinate(latitude: -1.0, longitude: 0.0)
        let west = GeoCoordinate(latitude: 0.0, longitude: -1.0)

        #expect(abs(GeoMath.initialBearingDegrees(from: center, to: north) - 0.0) < 1e-6)
        #expect(abs(GeoMath.initialBearingDegrees(from: center, to: east) - 90.0) < 1e-6)
        #expect(abs(GeoMath.initialBearingDegrees(from: center, to: south) - 180.0) < 1e-6)
        #expect(abs(GeoMath.initialBearingDegrees(from: center, to: west) - 270.0) < 1e-6)
    }

    @Test("Cardinal direction maps sector boundaries, negative angles, and non-finite inputs")
    func cardinalDirectionMapping() {
        #expect(GeoMath.cardinalDirection(forBearingDegrees: 0) == .north)
        #expect(GeoMath.cardinalDirection(forBearingDegrees: 22.4) == .north)
        #expect(GeoMath.cardinalDirection(forBearingDegrees: 22.5) == .northeast)
        #expect(GeoMath.cardinalDirection(forBearingDegrees: 67.5) == .east)
        #expect(GeoMath.cardinalDirection(forBearingDegrees: 135.0) == .southeast)
        #expect(GeoMath.cardinalDirection(forBearingDegrees: 180.0) == .south)
        #expect(GeoMath.cardinalDirection(forBearingDegrees: 225.0) == .southwest)
        #expect(GeoMath.cardinalDirection(forBearingDegrees: 270.0) == .west)
        #expect(GeoMath.cardinalDirection(forBearingDegrees: 315.0) == .northwest)
        #expect(GeoMath.cardinalDirection(forBearingDegrees: 337.5) == .north)
        #expect(GeoMath.cardinalDirection(forBearingDegrees: -45.0) == .northwest)
        #expect(GeoMath.cardinalDirection(forBearingDegrees: 450.0) == .east)
        #expect(GeoMath.cardinalDirection(forBearingDegrees: .nan) == .north)
        #expect(GeoMath.cardinalDirection(forBearingDegrees: .infinity) == .north)
    }

    @Test("Formats distance across metric/imperial thresholds and invalid values")
    func formatDistance() {
        #expect(GeoMath.formatDistance(meters: -50, units: .metric) == "0 m")
        #expect(GeoMath.formatDistance(meters: .nan, units: .metric) == "0 m")
        #expect(GeoMath.formatDistance(meters: 420.6, units: .metric) == "421 m")
        #expect(GeoMath.formatDistance(meters: 999.4, units: .metric) == "999 m")
        #expect(GeoMath.formatDistance(meters: 1_000.0, units: .metric) == "1.00 km")
        #expect(GeoMath.formatDistance(meters: 2_456.0, units: .metric) == "2.46 km")
        #expect(GeoMath.formatDistance(meters: 10_000.0, units: .metric) == "10.0 km")

        #expect(GeoMath.formatDistance(meters: 0, units: .imperial) == "0 ft")
        #expect(GeoMath.formatDistance(meters: 100.0, units: .imperial) == "328 ft")
        #expect(GeoMath.formatDistance(meters: 1_609.344, units: .imperial) == "1.00 mi")
        #expect(GeoMath.formatDistance(meters: 16_093.44, units: .imperial) == "10.0 mi")
    }

    @Test("Formats elevation with unit conversion and extreme-value clamping")
    func formatElevation() {
        #expect(GeoMath.formatElevation(meters: 1_234.6, units: .metric) == "1235 m")
        #expect(GeoMath.formatElevation(meters: -120.4, units: .metric) == "-120 m")
        #expect(GeoMath.formatElevation(meters: .nan, units: .metric) == "0 m")
        #expect(GeoMath.formatElevation(meters: 1_000.0, units: .imperial) == "3281 ft")
        #expect(GeoMath.formatElevation(meters: 1e12, units: .metric) == "1000000000 m")
        #expect(GeoMath.formatElevation(meters: -1e12, units: .metric) == "-1000000000 m")
    }

    @Test("Formats bearing with zero-padding, 360 rollover, and combined readout")
    func formatBearingAndCombined() {
        #expect(GeoMath.formatBearing(degrees: 48.2) == "048° NE")
        #expect(GeoMath.formatBearing(degrees: 359.6) == "000° N")
        #expect(GeoMath.formatBearing(degrees: -90.0) == "270° W")
        #expect(GeoMath.formatBearing(degrees: .nan) == "000° N")

        let origin = GeoCoordinate(latitude: 0.0, longitude: 0.0)
        let east = GeoCoordinate(latitude: 0.0, longitude: 0.01)
        let combined = GeoMath.formatDistanceAndBearing(from: origin, to: east, units: .metric)
        #expect(combined == "1.11 km · 090° E")
    }

    @Test("Formats signed fixed-point decimals and coordinate pairs with POSIX decimal dots")
    func formatFixedAndCoordinates() {
        #expect(GeoMath.formatFixed(0.0, decimals: 0) == "0")
        #expect(GeoMath.formatFixed(-0.000001, decimals: 4) == "0.0000")
        #expect(GeoMath.formatFixed(-0.0045, decimals: 4) == "-0.0045")
        #expect(GeoMath.formatFixed(39.2508, decimals: 5) == "39.25080")
        #expect(GeoMath.formatFixed(-106.2925, decimals: 2) == "-106.29")
        #expect(GeoMath.formatFixed(12.345, decimals: 3) == "12.345")
        #expect(GeoMath.formatFixed(1.234567, decimals: 9) == "1.234567")
        #expect(GeoMath.formatFixed(12.6, decimals: -2) == "13")
        #expect(GeoMath.formatCoordinatePair(latitude: 39.2508, longitude: -106.2925, decimals: 4) == "39.2508, -106.2925")
        #expect(GeoMath.formatCoordinatePair(latitude: 39.2508, longitude: -106.2925) == "39.25080, -106.29250")
    }
}
