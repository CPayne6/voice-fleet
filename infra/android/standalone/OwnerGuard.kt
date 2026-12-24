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

// Retain only event IDs, bounded in memory for the lifetime of the call service.
class ProactiveEvents(private val limit: Int = 256) {
    private val seen = LinkedHashMap<String, Unit>()
    @Synchronized fun accept(owner: OwnerGuard.Snapshot, id: String?): Boolean {
        if (id == null) return true // Older servers do not send event IDs.
        if (!id.matches(Regex("[a-f0-9]{64}"))) return false
        val key = owner.origin + "\u0000" + owner.marker + "\u0000" + id
        if (seen.containsKey(key)) return false
        seen[key] = Unit
        while (seen.size > limit) seen.remove(seen.keys.first())
        return true
    }
}
