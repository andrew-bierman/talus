package dev.talus.mobile

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File
import kotlin.math.abs
import kotlin.math.cos

/** Runs the cases in `tests/fixtures/follow-cases.json`, which hold nothing specific to Android. */
class LineFollowerTest {
    private val fixture = JSONObject(File("../../../tests/fixtures/follow-cases.json").readText())
    private val tolerance = fixture.getDouble("toleranceMeters")

    @Test
    fun everySharedCaseGivesTheExpectedReadout() {
        val problems = objects(fixture.getJSONArray("cases")).flatMap(::problemsIn)
        assertTrue(problems.joinToString("\n", "\n"), problems.isEmpty())
    }

    @Test
    fun aRowThatExpectsNothingFails() {
        val case = JSONObject("""{"name":"x","segments":[[[0,0]]],"steps":[{"at":[0,0],"expect":{}}]}""")
        assertEquals(listOf("x, step 1: expects nothing"), problemsIn(case))
        assertEquals(listOf("y: has no steps"), problemsIn(JSONObject("""{"name":"y","segments":[[[0,0]]],"steps":[]}""")))
    }

    @Test
    fun aLongLineIsFollowedQuickly() {
        val line = FollowLine(listOf(List(MAX_DRAWN_POINTS) { TrackPoint(10 + it / 25_000.0, 20.0) }))
        var readout: FollowReadout? = null
        val start = System.nanoTime()
        repeat(1_000) { readout = line.follow(GpsFix(10 + it / 25_000.0, 20.0), reversed = false, readout) }
        assertTrue("${(System.nanoTime() - start) / 1_000_000} ms", System.nanoTime() - start < 2_000_000_000)
        assertEquals(FollowState.ON_LINE, readout?.state)
    }

    private fun problemsIn(case: JSONObject): List<String> {
        val name = case.getString("name")
        val origin = case.optJSONArray("origin") ?: fixture.getJSONArray("origin")
        val line = FollowLine(
            arrays(case.getJSONArray("segments")).map { segment ->
                arrays(segment).map { place(origin, it).toTrackPoint() }
            },
        )
        val steps = objects(case.getJSONArray("steps"))
        if (steps.isEmpty()) return listOf("$name: has no steps")
        var reversed = if (case.has("reversed")) case.getBoolean("reversed") else null
        var readout: FollowReadout? = null
        var resumeAt: Double? = null
        return steps.flatMapIndexed { index, step ->
            val fix = place(origin, step.getJSONArray("at")).copy(accuracyMeters = step.optDouble("accuracy", 0.0).toFloat())
            if (step.optBoolean("turnRound")) {
                reversed = !checkNotNull(reversed)
                readout = readout?.turnedRound()
            }
            if (step.optBoolean("restart")) {
                resumeAt = checkNotNull(readout).furthest
                readout = null
            }
            val direction = reversed ?: line.startsNearerItsEnd(fix).also { reversed = it }
            val actual = line.follow(fix, direction, readout, resumeAt).also { readout = it }
            val expect = step.optJSONObject("expect") ?: JSONObject()
            val where = "$name, step ${index + 1}"
            if (!expect.has("state")) return@flatMapIndexed listOf("$where: expects nothing")
            val states = mapOf("on" to FollowState.ON_LINE, "off" to FollowState.OFF_LINE, "arrived" to FollowState.ARRIVED)
            buildList {
                if (actual.state != states.getValue(expect.getString("state"))) add("$where: $actual")
                fun near(key: String, value: Double) {
                    if (expect.has(key) && abs(value - expect.getDouble(key)) > tolerance) add("$where: $key is $value")
                }
                near("left", actual.metersLeft)
                near("off", actual.metersToLine)
                near("bearing", if (expect.optInt("bearing") == 0 && actual.bearingToLine > 180) actual.bearingToLine - 360 else actual.bearingToLine)
            }
        }
    }

    private fun place(origin: JSONArray, meters: JSONArray): GpsFix {
        val latitude = origin.getDouble(0) + Math.toDegrees(meters.getDouble(1) / 6_371_008.8)
        val longitude = origin.getDouble(1) +
            Math.toDegrees(meters.getDouble(0) / 6_371_008.8 / cos(Math.toRadians(origin.getDouble(0))))
        return GpsFix(latitude, if (longitude > 180) longitude - 360 else longitude)
    }

    private fun objects(array: JSONArray) = List(array.length(), array::getJSONObject)
    private fun arrays(array: JSONArray) = List(array.length(), array::getJSONArray)
}
