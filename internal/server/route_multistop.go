package server

import (
	"math"
	"sort"
)

// routeLeg summarizes one stop-to-stop segment of a multi-stop route.
type routeLeg struct {
	Index           int           `json:"index" doc:"Zero-based leg index between consecutive stops"`
	From            routeWaypoint `json:"from" doc:"Stop this leg departs from"`
	To              routeWaypoint `json:"to" doc:"Stop this leg arrives at"`
	DistanceKm      float64       `json:"distanceKm"`
	DistanceMeters  float64       `json:"distanceMeters"`
	DurationSeconds float64       `json:"durationSeconds"`
	AscentMeters    float64       `json:"ascentMeters" doc:"Cumulative climb along this leg (0 when no elevation data is available)"`
	DescentMeters   float64       `json:"descentMeters" doc:"Cumulative descent along this leg (0 when no elevation data is available)"`
}

// routeLegInput is the per-leg data read from a Valhalla trip leg.
type routeLegInput struct {
	LengthKm    float64
	TimeSec     float64
	ManeuverKm  float64
	ManeuverSec float64
	Elevation   []*float64
}

// buildRouteLegs turns Valhalla legs into stop-to-stop summaries. Valhalla
// summaries are preferred; maneuver totals, then the trip total (single leg
// only), fill in when a summary is absent.
func buildRouteLegs(waypoints []routeWaypoint, in []routeLegInput, tripKm, tripSec float64) []routeLeg {
	legs := make([]routeLeg, 0, len(in))
	for i, leg := range in {
		km, sec := leg.LengthKm, leg.TimeSec
		if km <= 0 {
			km = leg.ManeuverKm
		}
		if sec <= 0 {
			sec = leg.ManeuverSec
		}
		if len(in) == 1 {
			if km <= 0 {
				km = tripKm
			}
			if sec <= 0 {
				sec = tripSec
			}
		}
		legs = append(legs, routeLeg{
			Index:           i,
			From:            waypoints[min(i, len(waypoints)-1)],
			To:              waypoints[min(i+1, len(waypoints)-1)],
			DistanceKm:      km,
			DistanceMeters:  math.Round(km * 1000),
			DurationSeconds: sec,
		})
	}
	return legs
}

// mergeInlineElevation joins per-leg inline elevation arrays into one profile
// measured along the whole route. It returns nil unless every leg carries
// elevation, so callers fall back to the /height endpoint for the full shape.
func mergeInlineElevation(legs []routeLeg, inputs []routeLegInput) []elevationPoint {
	if len(legs) == 0 || len(legs) != len(inputs) {
		return nil
	}
	totalPoints := 0
	for i := range inputs {
		if len(inputs[i].Elevation) < 2 {
			return nil
		}
		totalPoints += len(inputs[i].Elevation)
	}
	merged := make([]elevationPoint, 0, totalPoints)
	offset := 0.0
	for i, leg := range legs {
		elevations := inputs[i].Elevation
		denom := float64(len(elevations) - 1)
		skipFirstValid := i > 0 && elevations[0] != nil
		legValid := 0
		for idx, val := range elevations {
			if val == nil || math.IsNaN(*val) || math.IsInf(*val, 0) {
				continue
			}
			legValid++
			if legValid == 1 && skipFirstValid {
				continue
			}
			dist := 0.0
			if denom > 0 && leg.DistanceKm > 0 {
				dist = math.Round((leg.DistanceKm*float64(idx)/denom)*1000) / 1000
			}
			merged = append(merged, elevationPoint{
				DistanceKm: math.Round((dist+offset)*1000) / 1000,
				ElevationM: math.Round(*val*10) / 10,
			})
		}
		if legValid < 2 {
			return nil
		}
		offset += leg.DistanceKm
	}
	return merged
}

// distancesAlongRoute returns the route distance in km of every coordinate.
// legEnds holds the index of each leg's last coordinate; each leg's shape is
// scaled to the leg's distance, so stops land exactly on the leg boundaries.
func distancesAlongRoute(coordinates [][2]float64, legEnds []int, legs []routeLeg) []float64 {
	out := make([]float64, len(coordinates))
	start, offset := 0, 0.0
	for i, end := range legEnds {
		length := 0.0
		if start < end {
			prev := gpxInPoint{Lon: coordinates[start][0], Lat: coordinates[start][1]}
			for j := start + 1; j <= end; j++ {
				cur := gpxInPoint{Lon: coordinates[j][0], Lat: coordinates[j][1]}
				length += haversineKm(prev, cur)
				out[j] = length
				prev = cur
			}
			if length > 0 {
				scale := legs[i].DistanceKm / length
				for j := start + 1; j <= end; j++ {
					out[j] = out[j]*scale + offset
				}
			} else if offset != 0 {
				for j := start + 1; j <= end; j++ {
					out[j] += offset
				}
			}
		}
		offset += legs[i].DistanceKm
		start = end
	}
	for j := start + 1; j < len(out); j++ {
		out[j] = offset
	}
	return out
}

// elevationAt interpolates the profile linearly in O(log N) and clamps outside its range.
func elevationAt(profile []elevationPoint, km float64) float64 {
	if km <= profile[0].DistanceKm {
		return profile[0].ElevationM
	}
	last := len(profile) - 1
	if km >= profile[last].DistanceKm {
		return profile[last].ElevationM
	}
	i := sort.Search(len(profile), func(i int) bool {
		return profile[i].DistanceKm >= km
	})
	if i <= 0 {
		return profile[0].ElevationM
	}
	a, b := profile[i-1], profile[i]
	span := b.DistanceKm - a.DistanceKm
	if span <= 0 {
		return b.ElevationM
	}
	return a.ElevationM + (b.ElevationM-a.ElevationM)*(km-a.DistanceKm)/span
}

// sliceElevation returns the profile between two distances, with interpolated
// end points so adjacent slices share a boundary and their totals add up.
func sliceElevation(profile []elevationPoint, fromKm, toKm float64) []elevationPoint {
	startIdx := sort.Search(len(profile), func(i int) bool {
		return profile[i].DistanceKm > fromKm
	})
	endIdx := startIdx
	if toKm > fromKm && startIdx < len(profile) {
		endIdx = startIdx + sort.Search(len(profile)-startIdx, func(i int) bool {
			return profile[startIdx+i].DistanceKm >= toKm
		})
	}
	out := make([]elevationPoint, 0, (endIdx-startIdx)+2)
	out = append(out, elevationPoint{DistanceKm: fromKm, ElevationM: elevationAt(profile, fromKm)})
	out = append(out, profile[startIdx:endIdx]...)
	return append(out, elevationPoint{DistanceKm: toKm, ElevationM: elevationAt(profile, toKm)})
}

func elevationGainLossRange(profile []elevationPoint, fromKm, toKm float64) (gain, loss float64) {
	prev := elevationAt(profile, fromKm)
	startIdx := sort.Search(len(profile), func(i int) bool {
		return profile[i].DistanceKm > fromKm
	})
	endIdx := startIdx
	if toKm > fromKm && startIdx < len(profile) {
		endIdx = startIdx + sort.Search(len(profile)-startIdx, func(i int) bool {
			return profile[startIdx+i].DistanceKm >= toKm
		})
	}
	for i := startIdx; i < endIdx; i++ {
		next := profile[i].ElevationM
		if delta := next - prev; delta > 0 {
			gain += delta
		} else {
			loss -= delta
		}
		prev = next
	}
	if delta := elevationAt(profile, toKm) - prev; delta > 0 {
		gain += delta
	} else {
		loss -= delta
	}
	return gain, loss
}

func elevationGainLoss(points []elevationPoint) (gain, loss float64) {
	for i := 1; i < len(points); i++ {
		delta := points[i].ElevationM - points[i-1].ElevationM
		if delta > 0 {
			gain += delta
		} else {
			loss -= delta
		}
	}
	return gain, loss
}

func roundTenth(v float64) float64 { return math.Round(v*10) / 10 }

// annotateLegElevation fills per-leg ascent/descent from the route profile and
// returns totals that equal the sum of the rounded legs (0 when no profile is available).
func annotateLegElevation(legs []routeLeg, profile []elevationPoint) (totalAscent, totalDescent float64) {
	if len(profile) < 2 || len(legs) == 0 {
		return 0, 0
	}
	var sumGain, sumLoss, start float64
	for i := range legs {
		end := start + legs[i].DistanceKm
		if i == len(legs)-1 {
			end = max(end, profile[len(profile)-1].DistanceKm)
		}
		gain, loss := elevationGainLossRange(profile, start, end)
		gain, loss = roundTenth(gain), roundTenth(loss)
		legs[i].AscentMeters, legs[i].DescentMeters = gain, loss
		sumGain += gain
		sumLoss += loss
		start = end
	}
	return roundTenth(sumGain), roundTenth(sumLoss)
}
