package com.voicefleet.app

// Tokens are opaque markers from a verified issuer/subject, never user-supplied labels.
class OwnerGuard {
    data class Snapshot(val origin: String, val marker: String, val generation: Long)
    private var current: Snapshot? = null
    private var generation = 0L
    private var revision = 0L
    private var paused = false
    @Synchronized fun begin(): Long { paused = true; return ++revision }
    @Synchronized fun finish(ticket: Long, origin: String?, marker: String?): Snapshot? {
        if (ticket != revision) return null
        paused = false
        return update(origin, marker)
    }
    @Synchronized fun update(origin: String?, marker: String?): Snapshot? {
        val valid = origin != null && marker != null && marker.matches(Regex("[a-f0-9]{64}"))
        if (!valid) { revision++; paused = false; if (current != null) generation++; current = null; return null }
        if (current?.origin != origin || current?.marker != marker) {
            generation++
            current = Snapshot(origin!!, marker!!, generation)
        }
        return current
    }
    @Synchronized fun valid(snapshot: Snapshot): Boolean = !paused && current == snapshot
    @Synchronized fun snapshot(): Snapshot? = if (paused) null else current
}
