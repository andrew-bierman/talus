import Foundation

/// One uniform distance bucket along a track's elevation profile for compact sparklines and charts.
public struct ElevationProfileBin: Sendable, Equatable, Hashable, Codable {
    public let index: Int
    public let startDistanceMeters: Double
    public let endDistanceMeters: Double
    public let minElevationMeters: Double
    public let maxElevationMeters: Double
    public let meanElevationMeters: Double
    public let sampleCount: Int

    public init(
        index: Int,
        startDistanceMeters: Double,
        endDistanceMeters: Double,
        minElevationMeters: Double,
        maxElevationMeters: Double,
        meanElevationMeters: Double,
        sampleCount: Int
    ) {
        self.index = index
        self.startDistanceMeters = startDistanceMeters
        self.endDistanceMeters = endDistanceMeters
        self.minElevationMeters = minElevationMeters
        self.maxElevationMeters = maxElevationMeters
        self.meanElevationMeters = meanElevationMeters
        self.sampleCount = sampleCount
    }
}

/// Summary telemetry and binned elevation profile computed from a `GPXTrack` without bridging segment gaps.
public struct GPXTrackAnalyticsSummary: Sendable, Equatable {
    public let totalDistanceMeters: Double
    public let segmentCount: Int
    public let pointCount: Int
    public let ascentMeters: Double
    public let descentMeters: Double
    public let minElevationMeters: Double?
    public let maxElevationMeters: Double?
    public let maxGradePercent: Double?
    public let movingDurationSeconds: TimeInterval
    public let averageMovingSpeedMetersPerSecond: Double?
    public let elevationBins: [ElevationProfileBin]

    public init(
        totalDistanceMeters: Double,
        segmentCount: Int,
        pointCount: Int,
        ascentMeters: Double,
        descentMeters: Double,
        minElevationMeters: Double?,
        maxElevationMeters: Double?,
        maxGradePercent: Double?,
        movingDurationSeconds: TimeInterval,
        averageMovingSpeedMetersPerSecond: Double?,
        elevationBins: [ElevationProfileBin]
    ) {
        self.totalDistanceMeters = totalDistanceMeters
        self.segmentCount = segmentCount
        self.pointCount = pointCount
        self.ascentMeters = ascentMeters
        self.descentMeters = descentMeters
        self.minElevationMeters = minElevationMeters
        self.maxElevationMeters = maxElevationMeters
        self.maxGradePercent = maxGradePercent
        self.movingDurationSeconds = movingDurationSeconds
        self.averageMovingSpeedMetersPerSecond = averageMovingSpeedMetersPerSecond
        self.elevationBins = elevationBins
    }
}

/// Offline GPX elevation-profile binning, segment-safe telemetry analytics, and iterative Douglas-Peucker simplification.
public enum GPXTrackAnalytics {
    /// Minimum horizontal step (meters) required to evaluate grade percentage so stationary GPS jitter cannot spike grade.
    public static let minimumGradeStepMeters: Double = 5.0
    public static let defaultMinimumMovingSpeedMPS: Double = 0.25
    public static let defaultMaxMovingGapSeconds: TimeInterval = 300.0

    public static func analyze(
        _ track: GPXTrack,
        binCount: Int = 24,
        minimumMovingSpeedMPS: Double = GPXTrackAnalytics.defaultMinimumMovingSpeedMPS,
        maxMovingGapSeconds: TimeInterval = GPXTrackAnalytics.defaultMaxMovingGapSeconds
    ) -> GPXTrackAnalyticsSummary {
        let nonEmptySegments = track.segments.filter { !$0.isEmpty }
        var totalDistance = 0.0
        var ascent = 0.0
        var descent = 0.0
        var minEle: Double?
        var maxEle: Double?
        var maxGrade: Double?
        var movingSeconds: TimeInterval = 0.0
        var movingDistance = 0.0

        var elevationSamples: [(distance: Double, elevation: Double)] = []
        elevationSamples.reserveCapacity(track.points.count)

        for segment in nonEmptySegments {
            var previous: GPXTrackPoint?
            var previousElevation: Double?

            for point in segment {
                if let prev = previous {
                    let stepMeters = GeoMath.distanceMeters(from: prev.coordinate, to: point.coordinate)
                    totalDistance += stepMeters

                    if let prevTime = prev.timestamp, let currTime = point.timestamp {
                        let dt = currTime.timeIntervalSince(prevTime)
                        if dt > 0, dt <= maxMovingGapSeconds {
                            let speed = stepMeters / dt
                            if speed >= minimumMovingSpeedMPS {
                                movingSeconds += dt
                                movingDistance += stepMeters
                            }
                        }
                    }

                    if let prevEle = prev.elevationMeters,
                       let currEle = point.elevationMeters,
                       stepMeters >= minimumGradeStepMeters
                    {
                        let grade = abs(currEle - prevEle) / stepMeters * 100.0
                        if grade.isFinite {
                            maxGrade = max(maxGrade ?? 0.0, grade)
                        }
                    }
                }

                if let ele = point.elevationMeters, ele.isFinite {
                    minEle = min(minEle ?? ele, ele)
                    maxEle = max(maxEle ?? ele, ele)
                    if let lastEle = previousElevation {
                        let delta = ele - lastEle
                        if delta > 0 { ascent += delta }
                        if delta < 0 { descent += -delta }
                    }
                    previousElevation = ele
                    elevationSamples.append((distance: totalDistance, elevation: ele))
                }
                previous = point
            }
        }

        let bins = buildElevationBins(
            samples: elevationSamples,
            totalDistanceMeters: totalDistance,
            requestedBins: binCount
        )

        let avgMovingSpeed = movingSeconds > 0 ? (movingDistance / movingSeconds) : nil

        return GPXTrackAnalyticsSummary(
            totalDistanceMeters: totalDistance,
            segmentCount: nonEmptySegments.count,
            pointCount: track.points.count,
            ascentMeters: ascent,
            descentMeters: descent,
            minElevationMeters: minEle,
            maxElevationMeters: maxEle,
            maxGradePercent: maxGrade,
            movingDurationSeconds: movingSeconds,
            averageMovingSpeedMetersPerSecond: avgMovingSpeed,
            elevationBins: bins
        )
    }

    /// Iterative Douglas-Peucker simplification preserving start/end points without risking recursion stack overflow.
    public static func simplify(
        _ points: [GPXTrackPoint],
        toleranceMeters: Double
    ) -> [GPXTrackPoint] {
        guard points.count > 2, toleranceMeters.isFinite, toleranceMeters > 0 else {
            return points
        }

        let toleranceSquared = toleranceMeters * toleranceMeters
        var keep = [Bool](repeating: false, count: points.count)
        keep[0] = true
        keep[points.count - 1] = true

        var stack: [(start: Int, end: Int)] = [(0, points.count - 1)]
        while let range = stack.popLast() {
            let start = range.start
            let end = range.end
            guard end - start > 1 else { continue }

            let anchorA = points[start]
            let anchorB = points[end]
            var farthestIndex = -1
            var maxDistSquared = -1.0

            for idx in (start + 1)..<end {
                let d2 = perpendicularDistanceMetersSquared(
                    point: points[idx],
                    segmentStart: anchorA,
                    segmentEnd: anchorB
                )
                if d2 > maxDistSquared {
                    maxDistSquared = d2
                    farthestIndex = idx
                }
            }

            if farthestIndex != -1, maxDistSquared > toleranceSquared {
                keep[farthestIndex] = true
                stack.append((start, farthestIndex))
                stack.append((farthestIndex, end))
            }
        }

        var simplified: [GPXTrackPoint] = []
        simplified.reserveCapacity(points.count)
        for idx in points.indices where keep[idx] {
            simplified.append(points[idx])
        }
        return simplified
    }

    /// Simplifies every segment in `track` independently while preserving segment boundaries and metadata.
    public static func simplify(_ track: GPXTrack, toleranceMeters: Double) throws -> GPXTrack {
        let simplifiedSegments = track.segments
            .filter { !$0.isEmpty }
            .map { simplify(Array($0), toleranceMeters: toleranceMeters) }
        return try GPXTrack(
            id: track.id,
            name: track.name,
            startedAt: track.startedAt,
            endedAt: track.endedAt,
            segments: simplifiedSegments
        )
    }

    private static func buildElevationBins(
        samples: [(distance: Double, elevation: Double)],
        totalDistanceMeters: Double,
        requestedBins: Int
    ) -> [ElevationProfileBin] {
        guard !samples.isEmpty, requestedBins > 0 else { return [] }
        let bucketCount = min(requestedBins, samples.count)

        if totalDistanceMeters <= 0 {
            let elevations = samples.map(\.elevation)
            let minVal = elevations.min() ?? 0
            let maxVal = elevations.max() ?? 0
            let meanVal = elevations.reduce(0, +) / Double(elevations.count)
            return [
                ElevationProfileBin(
                    index: 0,
                    startDistanceMeters: 0,
                    endDistanceMeters: 0,
                    minElevationMeters: minVal,
                    maxElevationMeters: maxVal,
                    meanElevationMeters: meanVal,
                    sampleCount: elevations.count
                ),
            ]
        }

        let binWidth = totalDistanceMeters / Double(bucketCount)
        var mins = [Double](repeating: .infinity, count: bucketCount)
        var maxs = [Double](repeating: -.infinity, count: bucketCount)
        var sums = [Double](repeating: 0, count: bucketCount)
        var counts = [Int](repeating: 0, count: bucketCount)

        for sample in samples {
            let rawIdx = Int((sample.distance / binWidth).rounded(.down))
            let idx = min(max(rawIdx, 0), bucketCount - 1)
            mins[idx] = min(mins[idx], sample.elevation)
            maxs[idx] = max(maxs[idx], sample.elevation)
            sums[idx] += sample.elevation
            counts[idx] += 1
        }

        var result: [ElevationProfileBin] = []
        result.reserveCapacity(bucketCount)
        for idx in 0..<bucketCount where counts[idx] > 0 {
            let startD = Double(idx) * binWidth
            let endD = idx == bucketCount - 1 ? totalDistanceMeters : Double(idx + 1) * binWidth
            result.append(
                ElevationProfileBin(
                    index: idx,
                    startDistanceMeters: startD,
                    endDistanceMeters: endD,
                    minElevationMeters: mins[idx],
                    maxElevationMeters: maxs[idx],
                    meanElevationMeters: sums[idx] / Double(counts[idx]),
                    sampleCount: counts[idx]
                )
            )
        }
        return result
    }

    /// Squared local-tangent-plane distance in square meters from `point` to segment `[segmentStart, segmentEnd]`.
    private static func perpendicularDistanceMetersSquared(
        point: GPXTrackPoint,
        segmentStart: GPXTrackPoint,
        segmentEnd: GPXTrackPoint
    ) -> Double {
        let midLatRad = ((segmentStart.latitude + segmentEnd.latitude) * 0.5) * .pi / 180.0
        let metersPerDegLat = GeoMath.earthMeanRadiusMeters * .pi / 180.0
        let metersPerDegLon = metersPerDegLat * cos(midLatRad)

        let px = (point.longitude - segmentStart.longitude) * metersPerDegLon
        let py = (point.latitude - segmentStart.latitude) * metersPerDegLat
        let dx = (segmentEnd.longitude - segmentStart.longitude) * metersPerDegLon
        let dy = (segmentEnd.latitude - segmentStart.latitude) * metersPerDegLat

        let lenSq = dx * dx + dy * dy
        if lenSq <= 1e-12 {
            return px * px + py * py
        }
        let t = min(1.0, max(0.0, (px * dx + py * dy) / lenSq))
        let projX = t * dx
        let projY = t * dy
        let rx = px - projX
        let ry = py - projY
        return rx * rx + ry * ry
    }
}
