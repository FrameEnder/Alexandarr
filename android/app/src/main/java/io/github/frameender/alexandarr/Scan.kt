package io.github.frameender.alexandarr

import org.json.JSONArray
import org.json.JSONObject
import java.security.MessageDigest

/**
 * Looks through folders for files the server has. Only files whose size matches a stored file are read, and
 * only past the first chunk when that chunk matches. Paths come back as the folder, a slash, and the path inside.
 */
class Scan(private val disk: Disk) {
    @Volatile var stop = false

    fun run(roots: List<String>, chunk: Long, sizes: Map<Long, Set<String>>, inner: Set<Long>, progress: (JSONObject) -> Unit): JSONArray {
        val out = JSONArray()
        var files = 0; var found = 0; var last = 0L
        val buf = ByteArray(chunk.toInt())
        for (root in roots) {
            if (stop) break
            progress(JSONObject().put("files", files).put("found", found).put("at", disk.label(root)))
            for (f in disk.tree(root, 40)) {
                if (stop) break
                files++
                val path = "${root.trimEnd('/')}/${f.path}"
                try {
                    sizes[f.size]?.let { firsts -> whole(f.ref, f.size, chunk, buf, firsts)?.let { out.put(JSONObject().put("path", path).put("size", f.size).put("whole", it).put("ref", f.ref)); found++ } }
                    if (f.size in inner) out.put(JSONObject().put("path", path).put("size", f.size).put("sha1", sha1(f.ref, f.size, buf)).put("ref", f.ref))
                } catch (_: Exception) { /* unreadable: skip it */ }
                val n = System.currentTimeMillis()
                if (n - last > 300) { last = n; progress(JSONObject().put("files", files).put("found", found).put("at", disk.label(root))) }
            }
        }
        progress(JSONObject().put("files", files).put("found", found).put("at", ""))
        return out
    }

    private fun whole(ref: String, size: Long, chunk: Long, buf: ByteArray, firsts: Set<String>): String? {
        val all = MessageDigest.getInstance("SHA-256")
        disk.read(ref).use { h ->
            var at = 0L
            while (at < size) {
                if (stop) return null
                val len = minOf(chunk, size - at).toInt()
                if (!h.read(at, buf, 0, len)) return null
                val d = MessageDigest.getInstance("SHA-256").apply { update(buf, 0, len) }.digest()
                if (at == 0L && Transfers.hex(d) !in firsts) return null
                all.update(d)
                at += len
            }
        }
        return Transfers.hex(all.digest())
    }
    private fun sha1(ref: String, size: Long, buf: ByteArray): String {
        val m = MessageDigest.getInstance("SHA-1")
        disk.read(ref).use { h -> var at = 0L; while (at < size) { val len = minOf(buf.size.toLong(), size - at).toInt(); if (!h.read(at, buf, 0, len)) break; m.update(buf, 0, len); at += len } }
        return Transfers.hex(m.digest())
    }
}
