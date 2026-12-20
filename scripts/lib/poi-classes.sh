#!/bin/sh
# Point classes for prepare-region.sh. The FTS5 baseline also keeps ways and
# relations, plus water and highway. Osmium point export cannot represent those ways.
TALUS_OSMIUM_NODE_KEYS="amenity tourism leisure place shop natural information"
TALUS_FTS5_KEYS="$TALUS_OSMIUM_NODE_KEYS water highway"
