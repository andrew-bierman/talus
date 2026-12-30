package dev.talus.mobile

import org.xml.sax.Attributes
import org.xml.sax.SAXException
import org.xml.sax.ext.DefaultHandler2
import java.io.BufferedInputStream
import java.io.CharConversionException
import java.io.InputStream
import java.util.Locale
import javax.xml.parsers.SAXParserFactory

/** More points than this make the map stall, so a longer track is listed but not drawn. */
internal const val MAX_DRAWN_POINTS = 250_000

private const val MAX_TEXT_LENGTH = 4_096
private const val LEXICAL_HANDLER = "http://xml.org/sax/properties/lexical-handler"
private const val NOT_GPX = "This file is damaged or is not a GPX file."
private val gpxNamespaces = setOf("", "http://www.topografix.com/GPX/1/0", "http://www.topografix.com/GPX/1/1")
private val MAX_DRAWN_POINTS_PROBLEM = "Can't be shown: more than %,d points.".format(Locale.US, MAX_DRAWN_POINTS)

private fun isReadChild(parent: String, child: String): Boolean = when (parent) {
    "trkseg" -> child == "trkpt"
    "trkpt", "rtept" -> child == "ele" || child == "time"
    "wpt" -> child == "ele" || child == "time" || child == "name" || child == "desc" || child == "type"
    "trk" -> child == "name" || child == "trkseg"
    "rte" -> child == "name" || child == "rtept"
    "gpx" -> child == "name" || child == "time" || child == "metadata" || child == "trk" || child == "rte" || child == "wpt"
    "metadata" -> child == "name" || child == "time"
    else -> false
}

/** One `<trk>` or `<rte>`. Nothing is drawn or measured between two segments. */
internal data class GpxPath(val name: String, val segments: List<List<TrackPoint>>)

internal data class GpxWaypoint(
    val name: String,
    val note: String,
    val type: String,
    val point: TrackPoint,
)

internal data class GpxDocument(
    val name: String,
    val tracks: List<GpxPath>,
    val routes: List<GpxPath>,
    val waypoints: List<GpxWaypoint>,
) {
    /** The lines a saved track draws: its tracks or, in a file without any, its routes. */
    val drawnSegments: List<List<TrackPoint>> get() = tracks.ifEmpty { routes }.flatMap { it.segments }
}

internal data class GpxSummary(
    val name: String,
    val createdAtIso: String,
    val pointCount: Int,
    val distanceMeters: Double,
    val problem: String?,
)

/** Reads a whole GPX file. Refuses a damaged one, and one with more than [maxPoints] points or [maxWaypoints] waypoints. */
internal fun readGpx(input: InputStream, maxPoints: Int = MAX_DRAWN_POINTS, maxWaypoints: Int = Int.MAX_VALUE): GpxDocument {
    val events = DocumentEvents(maxPoints, maxWaypoints)
    parseGpx(input, events)
    return events.document()
}

/** Never throws for a damaged file: the summary keeps what was read and says what is wrong. */
internal fun summarizeGpx(input: InputStream): GpxSummary {
    val events = SummaryEvents()
    val failure = runCatching { parseGpx(input, events) }.exceptionOrNull()
    val line = if (events.track.points > 0) events.track else events.route
    return GpxSummary(
        name = line.name.ifEmpty { events.track.name }.ifEmpty { events.fileName },
        createdAtIso = events.createdAtIso,
        pointCount = line.points,
        distanceMeters = line.meters,
        problem = when {
            failure != null -> "Can't be shown: the file is damaged."
            line.points == 0 -> "Can't be shown: the file has no track or route."
            else -> drawingProblem(line.points)
        },
    )
}

internal fun drawingProblem(pointCount: Int): String? =
    if (pointCount > MAX_DRAWN_POINTS) MAX_DRAWN_POINTS_PROBLEM else null

private abstract class GpxEvents {
    var fileName = ""
    var createdAtIso = ""

    abstract fun startPath(isRoute: Boolean)
    abstract fun pathName(name: String)
    abstract fun startSegment()
    abstract fun point(point: TrackPoint)
    abstract fun waypoint(waypoint: GpxWaypoint)
}

/** Keeps nothing that is empty, so that a file of empty tracks cannot fill the memory. */
private class DocumentEvents(private val maxPoints: Int, private val maxWaypoints: Int) : GpxEvents() {
    private class Path(val isRoute: Boolean) {
        var name = ""
        val segments = mutableListOf<MutableList<TrackPoint>>()
        val isEmpty get() = segments.all { it.isEmpty() }
    }

    private val paths = mutableListOf<Path>()
    private val waypoints = mutableListOf<GpxWaypoint>()
    private var points = 0

    override fun startPath(isRoute: Boolean) {
        if (paths.lastOrNull()?.isEmpty == true) paths.removeAt(paths.lastIndex)
        paths += Path(isRoute)
    }

    override fun pathName(name: String) {
        paths.last().name = name
    }

    override fun startSegment() {
        val segments = paths.last().segments
        if (segments.lastOrNull()?.isEmpty() != true) segments += mutableListOf<TrackPoint>()
    }

    override fun point(point: TrackPoint) {
        require(++points <= maxPoints) { "This GPX file has more than %,d points.".format(Locale.US, maxPoints) }
        paths.last().segments.last() += point
    }

    override fun waypoint(waypoint: GpxWaypoint) {
        require(waypoints.size < maxWaypoints) { "This GPX file has more than %,d waypoints.".format(Locale.US, maxWaypoints) }
        waypoints += waypoint
    }

    fun document(): GpxDocument {
        fun drawable(isRoute: Boolean) = paths
            .filter { it.isRoute == isRoute }
            .map { path -> GpxPath(path.name, path.segments.filter { it.isNotEmpty() }) }
            .filter { it.segments.isNotEmpty() }
        return GpxDocument(fileName, drawable(isRoute = false), drawable(isRoute = true), waypoints)
    }
}

private class SummaryEvents : GpxEvents() {
    class Line {
        var name = ""
        var points = 0
        var meters = 0.0
    }

    val track = Line()
    val route = Line()
    private var current = track
    private var previous: TrackPoint? = null

    override fun startPath(isRoute: Boolean) {
        current = if (isRoute) route else track
    }

    override fun pathName(name: String) {
        if (current.name.isEmpty()) current.name = name
    }

    override fun startSegment() {
        previous = null
    }

    override fun point(point: TrackPoint) {
        previous?.let { current.meters += haversineMeters(it.latitude, it.longitude, point.latitude, point.longitude) }
        current.points++
        previous = point
    }

    override fun waypoint(waypoint: GpxWaypoint) = Unit
}

private val gpxSaxFactory: ThreadLocal<SAXParserFactory> = ThreadLocal.withInitial {
    SAXParserFactory.newInstance().apply { isNamespaceAware = true }
}

private fun parseGpx(input: InputStream, events: GpxEvents) {
    val handler = GpxHandler(events)
    val parser = checkNotNull(gpxSaxFactory.get()).newSAXParser()
    // Without this handler startDTD is never called and a DOCTYPE would be accepted.
    parser.setProperty(LEXICAL_HANDLER, handler)
    val buffered = if (input is BufferedInputStream) input else BufferedInputStream(input, 64 * 1024)
    try {
        parser.parse(buffered, handler)
    } catch (error: SAXException) {
        throw IllegalArgumentException(NOT_GPX, error)
    } catch (error: CharConversionException) {
        throw IllegalArgumentException(NOT_GPX, error)
    }
}

private class GpxHandler(private val events: GpxEvents) : DefaultHandler2() {
    private val open = ArrayList<String>(6)
    private var ignoredDepth = 0
    private var namespace = ""
    private val text = StringBuilder()

    private var latitude = 0.0
    private var longitude = 0.0
    private var elevation: Double? = null
    private var time: String? = null
    private var name = ""
    private var note = ""
    private var type = ""

    // Talus never writes a DOCTYPE, and its entities can read other files or grow without limit.
    override fun startDTD(name: String?, publicId: String?, systemId: String?): Unit =
        throw IllegalArgumentException(NOT_GPX)

    override fun startElement(uri: String, localName: String, qName: String, attributes: Attributes) {
        val parent = open.lastOrNull()
        if (parent == null) {
            require(localName == "gpx" && uri in gpxNamespaces) { NOT_GPX }
            namespace = uri
        } else if (ignoredDepth > 0 || uri != namespace || !isReadChild(parent, localName)) {
            ignoredDepth++
            return
        }
        open += localName
        text.setLength(0)
        when (localName) {
            "trk" -> events.startPath(isRoute = false)
            "trkseg" -> events.startSegment()
            "rte" -> {
                events.startPath(isRoute = true)
                events.startSegment()
            }
            "trkpt", "rtept", "wpt" -> {
                latitude = coordinate(attributes, "lat")
                longitude = coordinate(attributes, "lon")
                elevation = null
                time = null
                name = ""
                note = ""
                type = ""
            }
        }
    }

    override fun characters(ch: CharArray, start: Int, length: Int) {
        if (ignoredDepth != 0 || length <= 0) return
        val remaining = MAX_TEXT_LENGTH - text.length
        if (remaining > 0) text.append(ch, start, length.coerceAtMost(remaining))
    }

    override fun endElement(uri: String, localName: String, qName: String) {
        if (ignoredDepth > 0) {
            ignoredDepth--
            return
        }
        open.removeAt(open.lastIndex)
        val parent = open.lastOrNull()
        when (localName) {
            "trkpt", "rtept" -> {
                text.setLength(0)
                events.point(point())
            }
            "wpt" -> {
                text.setLength(0)
                events.waypoint(GpxWaypoint(name, note, type, point()))
            }
            "ele" -> {
                val value = takeTrimmedText()
                elevation = value.toDoubleOrNull()?.takeIf { it.isFinite() }
            }
            "desc" -> note = takeTrimmedText()
            "type" -> type = takeTrimmedText()
            "name" -> {
                val value = takeTrimmedText()
                when (parent) {
                    "gpx", "metadata" -> events.fileName = value
                    "wpt" -> name = value
                    else -> events.pathName(value)
                }
            }
            "time" -> {
                val value = takeTrimmedText()
                when (parent) {
                    "gpx", "metadata" -> events.createdAtIso = value
                    else -> time = value.ifEmpty { null }
                }
            }
            else -> text.setLength(0)
        }
    }

    private fun takeTrimmedText(): String {
        val len = text.length
        if (len == 0) return ""
        var start = 0
        while (start < len && text[start].isWhitespace()) start++
        var end = len
        while (end > start && text[end - 1].isWhitespace()) end--
        val value = if (start >= end) "" else text.substring(start, end)
        text.setLength(0)
        return value
    }

    private fun point() = TrackPoint(latitude, longitude, elevation, time)

    private fun coordinate(attributes: Attributes, name: String): Double {
        val raw = attributes.getValue("", name)
        val trimmed = if (raw != null && raw.isNotEmpty() && (raw[0].isWhitespace() || raw[raw.length - 1].isWhitespace())) {
            raw.trim()
        } else {
            raw
        }
        return requireNotNull(trimmed?.toDoubleOrNull()) { "A point in this GPX file has no $name." }
    }
}
