package io.github.frameender.alexandarr

import org.json.JSONArray
import org.json.JSONObject
import java.security.MessageDigest
import java.util.Base64

/** Save files on this device, for cloud saves. The page decides what to sync; this reads, hashes and writes. */
class Saves(private val disk: Disk) {
    /**
     * Files in each root ({key, root, match}) whose name matches `match` (a regular expression, any case; null for
     * all), with SHA-256. Paths come back as key/relative path, or just the relative path when the key is empty.
     */
    fun list(roots: JSONArray): JSONArray {
        val out = JSONArray()
        for (i in 0 until roots.length()) {
            val o = roots.getJSONObject(i)
            val key = o.optString("key")
            val re = if (o.isNull("match") || o.optString("match").isEmpty()) null else Regex(o.getString("match"), RegexOption.IGNORE_CASE)
            for (f in disk.tree(o.getString("root"), DEPTH)) {
                if (out.length() >= MAX_FILES) return out
                if (f.size > MAX_FILE || (re != null && !re.containsMatchIn(f.path.substringAfterLast('/')))) continue
                out.put(JSONObject().put("path", if (key.isEmpty()) f.path else "$key/${f.path}").put("size", f.size).put("mtime", f.modified).put("sha", Transfers.hex(MessageDigest.getInstance("SHA-256").digest(bytes(f.ref, f.size)))))
            }
        }
        return out
    }

    private fun bytes(ref: String, size: Long): ByteArray {
        val b = ByteArray(size.toInt())
        disk.read(ref).use { if (size > 0 && !it.read(0, b, 0, b.size)) throw Fatal("A save file changed while it was being read.") }
        return b
    }
    private fun find(root: String, rel: String): String? {
        val parts = safe(rel)
        var cur = disk.ensure(root, "")
        for (p in parts) cur = disk.children(cur).entries.firstOrNull { it.key.equals(p, true) }?.value ?: return null
        return cur
    }
    fun read(root: String, rel: String): String { val r = find(root, rel) ?: throw Fatal("$rel isn't there any more."); return Base64.getEncoder().encodeToString(bytes(r, disk.size(r))) }
    fun write(root: String, rel: String, data: String) {
        val parts = safe(rel)
        val dir = disk.ensure(root, parts.dropLast(1).joinToString("/"))
        val ref = disk.children(dir).entries.firstOrNull { it.key.equals(parts.last(), true) }?.value ?: disk.child(dir, parts.last(), false)
        disk.overwrite(ref, Base64.getDecoder().decode(data))
    }

    companion object {
        const val MAX_FILE = 64L shl 20
        const val MAX_FILES = 5000
        const val DEPTH = 5
        /** The path's parts, refusing anything that climbs out. */
        fun safe(rel: String): List<String> {
            val p = rel.split('/', '\\').filter { it.isNotEmpty() && it != "." }
            if (p.isEmpty() || p.any { it == ".." || it.any { c -> c.code < 32 } }) throw Fatal("$rel isn't a usable file path.")
            return p
        }
    }
}
