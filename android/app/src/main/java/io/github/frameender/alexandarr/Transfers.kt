package io.github.frameender.alexandarr

import okhttp3.Call
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.RequestBody
import okio.BufferedSink
import org.json.JSONArray
import org.json.JSONObject
import java.io.EOFException
import java.io.File
import java.io.IOException
import java.nio.ByteBuffer
import java.security.MessageDigest
import java.util.BitSet
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CopyOnWriteArraySet
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicLong
import java.util.concurrent.atomic.AtomicReference
import kotlin.concurrent.thread

/** The same protocol and the same guarantees as the desktop engine: packed, parallel, checked, resumable. */
class Transfers(private val dir: File, private val disk: Disk, private val server: (String) -> Server?, private val connections: () -> Int, private val changed: () -> Unit) {
    class Job(val j: JSONObject) {
        val id: String get() = j.getString("id")
        val up get() = j.getString("dir") == "up"
        val done = AtomicLong()
        @Volatile var run: Run? = null
        @Volatile var rate = 0.0
        var state: String
            get() = j.getString("state")
            set(v) { j.put("state", v) }
    }
    class Run { @Volatile var stop = false; val calls = CopyOnWriteArraySet<Call>(); fun cancel() { stop = true; calls.forEach { it.cancel() } } }
    private class Stopped : IOException()
    private data class Piece(val file: Int, val chunk: Int, val len: Int)

    private val jobs = ConcurrentHashMap<String, Job>()

    init {
        dir.mkdirs()
        for (f in dir.listFiles { f: File -> f.name.endsWith(".json") }.orEmpty()) runCatching {
            val b = Job(JSONObject(f.readText()))
            if (b.state in LIVE) b.state = "queued"
            b.done.set(b.j.optLong("done"))
            jobs[b.id] = b
        }.onFailure { f.delete() }
    }

    fun active() = jobs.values.filter { it.state in LIVE }
    fun list(current: String?): JSONArray = JSONArray(jobs.values.sortedByDescending { it.j.getDouble("at") }.map { b ->
        JSONObject().also { o ->
            for (k in listOf("id", "dir", "title", "size", "state", "error", "path", "at", "linked", "missing")) if (b.j.has(k)) o.put(k, b.j.get(k))
            if (b.j.getString("server") == current) for (k in listOf("game_id", "version_id")) if (b.j.has(k)) o.put(k, b.j.get(k))
            b.j.optJSONArray("finals")?.let { o.put("parts", it.length()) }
            o.put("done", b.done.get()).put("rate", b.rate.toLong())
        }
    })

    private fun save(b: Job) {
        synchronized(b) {
            if (!jobs.containsKey(b.id)) return
            b.j.put("done", b.done.get())
            val t = File(dir, "${b.id}.tmp")
            t.writeText(b.j.toString())
            t.renameTo(File(dir, "${b.id}.json"))
        }
    }
    private fun add(o: JSONObject): String = addAll(listOf(o)).first()
    private fun addAll(l: List<JSONObject>): List<String> {
        // Later ones get a slightly later time, so a batch keeps its order after a restart.
        val at = System.currentTimeMillis() / 1000.0
        val made = l.mapIndexed { i, o -> Job(o.put("id", UUID.randomUUID().toString()).put("state", "queued").put("at", at + i / 1e5)) }
        made.forEach { jobs[it.id] = it; save(it) }
        changed(); next()
        return made.map { it.id }
    }
    fun job(server: String, source: String, name: String, size: Long, title: String, opts: JSONObject): JSONObject =
        JSONObject().put("dir", "up").put("server", server).put("source", source).put("title", title.ifEmpty { name }).put("size", size).put("opts", opts)
    fun upload(server: String, source: String, name: String, size: Long, title: String, opts: JSONObject) = add(job(server, source, name, size, title, opts))
    fun uploadAll(l: List<JSONObject>) = addAll(l)
    fun download(server: String, version: Long, game: Long, title: String, target: String, flat: Boolean = false): String {
        jobs.values.firstOrNull { !it.up && it.j.getString("server") == server && it.j.getLong("version_id") == version && it.state != "done" }?.let { resume(it.id); return it.id }
        return add(JSONObject().put("dir", "down").put("server", server).put("version_id", version).put("game_id", game).put("title", title).put("target", target).put("flat", flat).put("size", 0))
    }

    /**
     * Checks that finished games are still where they were put, since files can be deleted or moved by hand. A game
     * whose files are all gone is forgotten; one missing some is marked. When the card or folder it's on can't be
     * reached, or the system won't say, nothing is decided. Returns how many changed.
     */
    fun recheck(): Int {
        var n = 0
        for (b in jobs.values.toList()) {
            if (b.up || b.state != "done") continue
            val f = b.j.optString("final").ifEmpty { null } ?: continue
            if (!disk.reachable(f)) continue
            val list = b.j.optJSONArray("finals")?.let { a -> (0 until a.length()).map { a.getString(it) } } ?: listOf(f)
            val there = list.map { disk.exists(it) }
            if (there.any { it == null }) continue
            val gone = there.count { it == false }
            if (gone == list.size) { remove(b.id); n++; continue }
            if (gone != b.j.optInt("missing")) { if (gone > 0) b.j.put("missing", gone) else b.j.remove("missing"); save(b); n++ }
        }
        if (n > 0) changed()
        return n
    }

    /** Marks games found on this device as installed there, as if they had been downloaded. ref is the file or folder. */
    fun link(server: String, list: List<JSONObject>): List<String> {
        val at = System.currentTimeMillis() / 1000.0
        val ids = list.mapIndexed { i, o ->
            jobs.values.firstOrNull { !it.up && it.state == "done" && it.j.getString("server") == server && it.j.optLong("version_id") == o.getLong("version_id") && it.j.optString("final") == o.getString("ref") }?.id
                ?: Job(JSONObject().put("id", UUID.randomUUID().toString()).put("dir", "down").put("server", server).put("version_id", o.getLong("version_id")).put("game_id", o.getLong("game_id"))
                    .put("title", o.getString("title")).put("size", o.optLong("size")).put("state", "done").put("at", at + i / 1e5).put("path", o.getString("label")).put("final", o.getString("ref")).put("linked", true).apply { o.optJSONArray("refs")?.let { put("finals", it) } })
                    .also { it.done.set(o.optLong("size")); jobs[it.id] = it; save(it) }.id
        }
        changed()
        return ids
    }

    private val tries = java.util.concurrent.atomic.AtomicInteger()
    @Volatile private var holdUntil = 0L

    /** The server is restarting or the network is gone: keep the queue and try again, for about five minutes. */
    private fun waitForServer(b: Job) {
        val n = tries.incrementAndGet()
        if (n > 15) { tries.set(0); jobs.values.filter { it.state == "queued" || it === b }.forEach { it.state = "paused"; it.j.put("error", "The server can't be reached. Press Resume when it's back."); save(it) }; return }
        b.state = "queued"; b.j.put("error", "The server can't be reached. Trying again every 20 seconds.")
        holdUntil = System.currentTimeMillis() + holdFor
        thread(name = "hold", isDaemon = true) { Thread.sleep(holdFor + 50); next() }
    }
    var holdFor = 20000L

    @Synchronized fun next() {
        if (System.currentTimeMillis() < holdUntil) return
        for (up in listOf(true, false)) {
            val all = jobs.values.filter { it.up == up }
            if (all.any { it.run != null }) continue
            val b = all.filter { it.state == "queued" }.minByOrNull { it.j.getDouble("at") } ?: continue
            val run = Run()
            b.run = run
            thread(name = "transfer") { work(b, run) }
        }
    }

    private fun work(b: Job, run: Run) {
        b.j.remove("error")
        val meter = thread(name = "meter", isDaemon = true) {
            var last = b.done.get()
            try { while (true) { Thread.sleep(1000); val d = b.done.get(); if (b.state == "running") b.rate = b.rate * .6 + (d - last).coerceAtLeast(0) * .4; last = d; changed() } } catch (_: InterruptedException) { }
        }
        try {
            val s = server(b.j.getString("server")) ?: throw Fatal("This transfer belongs to a server that was removed from the app. Add it again to resume.")
            if (b.up) send(b, s, run) else fetch(b, s, run)
            if (!run.stop) { b.state = "done"; b.done.set(b.j.getLong("size")); tries.set(0) }
        } catch (e: Throwable) {
            if (!run.stop) { if (Net.unreachable(e)) waitForServer(b) else { b.state = "error"; b.j.put("error", Net.explain(e)) } }
        }
        meter.interrupt()
        b.rate = 0.0
        b.run = null
        save(b)
        synchronized(b) { (b as Object).notifyAll() }
        changed(); next()
    }

    private fun stop(b: Job) { val r = b.run ?: return; r.cancel(); synchronized(b) { while (b.run === r) (b as Object).wait(200) } }
    /** One or many. Waiting ones are held back first, so stopping one doesn't start the next. */
    fun act(ids: List<String>, action: String) {
        if (action == "resume") { holdUntil = 0; tries.set(0) } else ids.forEach { i -> jobs[i]?.let { if (it.state == "queued") it.state = "paused" } }
        for (i in ids) when (action) { "pause" -> pause(i); "resume" -> resume(i); else -> remove(i) }
    }
    fun resume(id: String) { val b = jobs[id] ?: return; if (b.run == null && b.state != "done") { b.state = "queued"; b.j.remove("error"); save(b); changed(); next() } }
    fun pause(id: String, why: String? = null) { val b = jobs[id] ?: return; if (b.state == "done") return; b.state = "paused"; stop(b); b.state = "paused"; if (why != null) b.j.put("error", why) else b.j.remove("error"); save(b); changed(); next() }
    fun pauseAll(why: String) { val l = active(); l.forEach { if (it.state == "queued") it.state = "paused" }; l.forEach { pause(it.id, why) } }
    /** Deletes a downloaded game's folder from this device, then forgets the download. */
    fun deleteFiles(id: String) {
        val b = jobs[id] ?: throw Fatal("That download is no longer listed.")
        if (b.state != "done") { remove(id); return }
        // A game placed loose in a platform folder deletes just its own files, never the folder or its neighbours.
        b.j.optJSONArray("finals")?.let { l ->
            for (i in 0 until l.length()) try { disk.delete(l.getString(i)) } catch (_: java.io.FileNotFoundException) { /* already gone */ } catch (e: Exception) { throw Fatal("A file couldn't be deleted: ${e.message}") }
            remove(id); return
        }
        val f = b.j.optString("final")
        if (f.isEmpty()) throw Fatal("This game was downloaded by an older version of the app, so it can't find the folder. Delete ${b.j.optString("path")} with the Files app.")
        try { disk.delete(f) } catch (_: java.io.FileNotFoundException) { /* already gone */ } catch (e: Exception) { throw Fatal("The folder couldn't be deleted: ${e.message}") }
        remove(id)
    }

    fun remove(id: String) {
        val b = jobs[id] ?: return
        b.run?.cancel(); stop(b)
        jobs.remove(id)
        File(dir, "$id.json").delete(); File(dir, "$id.docs").delete()
        changed()
        if (b.state != "done") {
            if (b.up && b.j.has("upload")) runCatching { Net.json(server(b.j.getString("server"))!!, "DELETE", "/uploads/${b.j.getString("upload")}") }
            // Only ever the working folder this job made.
            if (!b.up && b.j.has("work")) runCatching { disk.delete(b.j.getString("work")) }
        }
        next()
    }

    private fun packs(sizes: LongArray, chunk: Long, need: (Int, Int) -> Boolean): Iterator<List<Piece>> = iterator {
        var cur = ArrayList<Piece>()
        var n = 0L
        for (f in sizes.indices) {
            var c = 0
            while (c * chunk < sizes[f]) {
                if (need(f, c)) {
                    val len = minOf(chunk, sizes[f] - c * chunk).toInt()
                    if (cur.isNotEmpty() && (n + len > PACK || cur.size >= MAX_FRAMES)) { yield(cur); cur = ArrayList(); n = 0 }
                    cur.add(Piece(f, c, len)); n += len
                }
                c++
            }
        }
        if (cur.isNotEmpty()) yield(cur)
    }

    /** Runs `job` over every pack on several threads, retrying what can be retried. Returns how many packs there were. */
    private fun pool(run: Run, it: Iterator<List<Piece>>, job: (List<Piece>) -> Unit): Int {
        val failed = AtomicReference<Throwable>()
        val count = AtomicLong()
        val ts = List(connections()) {
            _ -> thread(name = "lane") {
                try {
                    while (!run.stop && failed.get() == null) {
                        val g = synchronized(it) { if (it.hasNext()) it.next() else null } ?: break
                        count.incrementAndGet()
                        var n = 0
                        while (true) {
                            try { job(g); break } catch (e: Throwable) {
                                if (run.stop || failed.get() != null) return@thread
                                val fatal = e !is IOException || e is Fatal || e is java.io.FileNotFoundException || (e is ApiError && (e.status in 400..499 && e.status != 429 || e.status == 507)) || e.message.orEmpty().contains("ENOSPC") || e is javax.net.ssl.SSLHandshakeException
                                if (fatal || n >= 7) { failed.compareAndSet(null, e); run.calls.forEach { c -> c.cancel() }; return@thread }
                                Thread.sleep(minOf(15000L, 400L shl n++))
                            }
                        }
                    }
                } catch (e: Throwable) { failed.compareAndSet(null, e) }
            }
        }
        ts.forEach { t -> t.join() }
        if (run.stop) throw Stopped()
        failed.get()?.let { e -> throw e }
        return count.get().toInt()
    }

    private fun call(s: Server, run: Run, path: String, body: RequestBody) = Net.client(s).newBuilder().readTimeout(5, TimeUnit.MINUTES).build().newCall(Net.request(s, "POST", path, body)).also { run.calls.add(it); if (run.stop) it.cancel() }

    private fun send(b: Job, s: Server, run: Run) {
        b.state = "scanning"; changed()
        val l = disk.open(b.j.getString("source"))
        val sig = hex(MessageDigest.getInstance("SHA-256").digest(l.files.joinToString("\n") { "${it.path}|${it.size}|${it.modified}" }.toByteArray()))
        if (b.j.has("upload") && b.j.optString("sig") != sig) { runCatching { Net.json(s, "DELETE", "/uploads/${b.j.getString("upload")}") }; b.j.remove("upload") }
        b.j.put("size", l.size)
        var st: JSONObject? = null
        if (b.j.has("upload")) st = try { Net.json(s, "GET", "/uploads/${b.j.getString("upload")}", null, 600) } catch (e: ApiError) { if (e.status == 404) null else throw e }
        // Finished already: an earlier try got that far before the answer was lost (a dropped connection, the app
        // closed while a big game was put in place). Take the result rather than uploading it all again.
        if (st?.optString("state") == "done") { b.j.put("game_id", st.getLong("game_id")).put("version_id", st.getLong("version_id")); return }
        if (st == null) {
            val o = JSONObject(b.j.getJSONObject("opts").toString()).put("name", l.name).put("kind", if (l.folder) "folder" else "file").put("dirs", JSONArray(l.dirs))
                .put("files", JSONArray(l.files.map { JSONObject().put("path", it.path).put("size", it.size) }))
            st = Net.json(s, "POST", "/uploads", o, 300)
            b.j.put("upload", st.getString("id")).put("sig", sig).put("reused", false); save(b)
        }
        // A new version of a game the server has: chunks the old versions hold are copied there instead of sent.
        if (!b.j.getJSONObject("opts").isNull("game_id") && !b.j.optBoolean("reused")) {
            val chunk = st!!.getLong("chunk_size")
            val buf = ByteArray(chunk.toInt())
            val all = JSONArray()
            for (f in l.files) {
                val list = JSONArray()
                disk.read(f.ref).use { h ->
                    var at = 0L
                    while (at < f.size) {
                        if (run.stop) throw Stopped()
                        val len = minOf(chunk, f.size - at).toInt()
                        if (!h.read(at, buf, 0, len)) throw Fatal("${f.path} changed while it was being uploaded.")
                        list.put(hex(MessageDigest.getInstance("SHA-256").apply { update(buf, 0, len) }.digest()))
                        at += len
                    }
                }
                all.put(list)
            }
            try { Net.json(s, "POST", "/uploads/${b.j.getString("upload")}/reuse", JSONObject().put("files", all), 3600) } catch (e: ApiError) { if (e.status != 404) throw e }
            b.j.put("reused", true); save(b)
            st = Net.json(s, "GET", "/uploads/${b.j.getString("upload")}")
        }
        val id = b.j.getString("upload")
        val sizes = LongArray(l.files.size) { l.files[it].size }
        val type = "application/octet-stream".toMediaType()
        for (round in 0..5) {
            val have = HashMap<Int, BitSet>()
            val h = st!!.getJSONArray("have")
            for (i in 0 until h.length()) { val r = h.getJSONArray(i); have.getOrPut(r.getInt(0)) { BitSet() }.set(r.getInt(1), r.getInt(1) + r.getInt(2)) }
            val chunk = st.getLong("chunk_size")
            b.done.set(st.getLong("received")); b.state = "running"; changed()
            val sent = pool(run, packs(sizes, chunk) { f, c -> have[f]?.get(c) != true }) { pack ->
                val counted = AtomicLong()
                val body = object : RequestBody() {
                    override fun contentType() = type
                    override fun contentLength() = pack.sumOf { it.len.toLong() + HEAD }
                    // Read and hash one chunk at a time, so many lanes don't fill the memory.
                    override fun writeTo(sink: BufferedSink) {
                        var buf = ByteArray(0)
                        for (p in pack) {
                            if (buf.size < p.len) buf = ByteArray(p.len)
                            if (!disk.read(l.files[p.file].ref).use { it.read(p.chunk * chunk, buf, 0, p.len) }) throw Fatal("${l.files[p.file].path} changed while it was being uploaded.")
                            sink.write(ByteBuffer.allocate(12).putInt(p.file).putInt(p.chunk).putInt(p.len).array())
                            sink.write(MessageDigest.getInstance("SHA-256").apply { update(buf, 0, p.len) }.digest())
                            var at = 0
                            while (at < p.len) { val n = minOf(1 shl 18, p.len - at); sink.write(buf, at, n); sink.flush(); at += n; counted.addAndGet(n.toLong()); b.done.addAndGet(n.toLong()) }
                        }
                    }
                }
                val c = call(s, run, "/api/v1/uploads/$id/chunks", body)
                try { Net.check(c.execute()).use { if (JSONObject(it.body!!.string()).getJSONArray("bad").length() > 0) throw IOException("Some pieces arrived damaged.") } }
                catch (e: Throwable) { b.done.addAndGet(-counted.get()); throw e } finally { run.calls.remove(c) }
            }
            if (sent == 0) break
            if (round == 5) throw Fatal("The server keeps missing pieces of this upload.")
            st = Net.json(s, "GET", "/uploads/$id")
        }
        b.state = "finishing"; b.rate = 0.0; changed()
        val r = Net.json(s, "POST", "/uploads/$id/complete", null, 3600)
        b.j.put("game_id", r.getLong("game_id")).put("version_id", r.getLong("version_id"))
    }

    private fun fetch(b: Job, s: Server, run: Run) {
        b.state = "scanning"; changed()
        val v = b.j.getLong("version_id")
        val m = Net.json(s, "GET", "/versions/$v/manifest?start=1", null, 300)
        b.j.put("size", m.getLong("size"))
        val name = folderName(m.getString("title"))
        if (!b.j.has("work")) { b.j.put("work", disk.newFolder(b.j.getString("target"), name + SafDisk.PART)); save(b) }
        val work = b.j.getString("work")
        val files = m.getJSONArray("files")
        val n = files.length()
        val chunk = m.getLong("chunk_size")
        val sizes = LongArray(n) { files.getJSONObject(it).getLong("size") }
        val hashes = Array(n) { files.getJSONObject(it).getString("hashes") }
        val paths = Array(n) { files.getJSONObject(it).getString("path").also(::checkPath) }

        // Make every file first. Addresses are kept, because the system may adjust names.
        val known = File(dir, "${b.id}.docs")
        val refs = arrayOfNulls<String>(n)
        if (known.exists()) known.readLines().forEachIndexed { i, x -> if (i < n) refs[i] = x }
        if (refs.any { it == null }) {
            val folders = HashMap<String, Pair<String, MutableMap<String, String>>>()
            fun folder(p: String): Pair<String, MutableMap<String, String>> = folders.getOrPut(p) {
                if (p.isEmpty()) work to disk.children(work).toMutableMap()
                else { val up = folder(p.substringBeforeLast('/', "")); val x = p.substringAfterLast('/'); val fresh = x !in up.second; val u = up.second.getOrPut(x) { disk.child(up.first, x, true) }; u to if (fresh) HashMap() else disk.children(u).toMutableMap() }
            }
            val dirs = m.getJSONArray("dirs")
            for (i in 0 until dirs.length()) folder(dirs.getString(i).also(::checkPath))
            for (i in 0 until n) {
                if (run.stop) throw Stopped()
                val d = folder(paths[i].substringBeforeLast('/', "")); val x = paths[i].substringAfterLast('/')
                refs[i] = d.second.getOrPut(x) { disk.child(d.first, x, false) }
            }
            known.writeText(refs.joinToString("\n"))
        }

        // What is already here, checked against the hashes.
        val have = Array(n) { BitSet() }
        b.j.optJSONObject("have")?.let { h -> for (k in h.keys()) have[k.toInt()] = BitSet.valueOf(unhex(h.getString(k))) }
        fun ok(f: Int, c: Int, buf: ByteArray, len: Int) = hex(MessageDigest.getInstance("SHA-256").apply { update(buf, 0, len) }.digest()).equals(hashes[f].substring(c * 64, c * 64 + 64), true)
        b.done.set(0)
        val buf = ByteArray(chunk.toInt())
        for (f in 0 until n) {
            if (have[f].isEmpty) continue
            val h = try { disk.read(refs[f]!!) } catch (_: IOException) { have[f].clear(); continue }
            h.use { var c = have[f].nextSetBit(0); while (c >= 0) { if (run.stop) throw Stopped(); val len = minOf(chunk, sizes[f] - c * chunk).toInt(); if (it.read(c * chunk, buf, 0, len) && ok(f, c, buf, len)) b.done.addAndGet(len.toLong()) else have[f].clear(c); c = have[f].nextSetBit(c + 1) } }
        }
        var saved = System.currentTimeMillis()
        fun keep() = synchronized(have) { b.j.put("have", JSONObject().also { o -> have.forEachIndexed { i, x -> if (!x.isEmpty) o.put(i.toString(), hex(x.toByteArray())) } }); save(b) }
        b.state = "running"; changed()
        try {
            pool(run, packs(sizes, chunk) { f, c -> synchronized(have) { !have[f].get(c) } }) { pack ->
                val todo = pack.filter { p -> synchronized(have) { !have[p.file].get(p.chunk) } }
                if (todo.isEmpty()) return@pool
                var loose = 0L
                val c = call(s, run, "/api/v1/versions/$v/chunks", Net.bytes(JSONObject().put("chunks", JSONArray(todo.map { JSONArray(listOf(it.file, it.chunk)) })).toString().toByteArray(), true))
                try {
                    Net.check(c.execute()).use { r ->
                        val src = r.body!!.source()
                        var data = ByteArray(0)
                        for (p in todo) {
                            val h = ByteBuffer.wrap(src.readByteArray(HEAD.toLong()))
                            if (h.getInt() != p.file || h.getInt() != p.chunk || h.getInt() != p.len) throw IOException("The server sent the wrong piece.")
                            if (data.size < p.len) data = ByteArray(p.len)
                            var at = 0
                            while (at < p.len) { val k = src.read(data, at, minOf(1 shl 18, p.len - at)); if (k < 0) throw EOFException(); at += k; loose += k; b.done.addAndGet(k.toLong()) }
                            if (!ok(p.file, p.chunk, data, p.len)) throw IOException("${paths[p.file]} arrived damaged.")
                            disk.write(refs[p.file]!!).use { it.write(p.chunk * chunk, data, p.len) }
                            synchronized(have) { have[p.file].set(p.chunk) }
                            loose -= p.len
                        }
                    }
                } catch (e: Throwable) { b.done.addAndGet(-loose); throw e } finally { run.calls.remove(c) }
                if (System.currentTimeMillis() - saved > 3000) { saved = System.currentTimeMillis(); keep() }
            }
        } finally { keep() }
        b.state = "finishing"; b.rate = 0.0; changed()
        val plan = if (b.j.optBoolean("flat")) flatPlan(paths, sizes) else null
        if (plan != null) {
            // ROMs go straight into the platform folder, as front ends like ES-DE expect: no folder per game.
            val (keep, main) = plan
            val target = b.j.getString("target")
            // The folder inside the work folder that holds a file, for moving it out.
            fun parent(p: String): String { var cur = work; for (x in p.split('/').dropLast(1)) cur = disk.children(cur)[x] ?: return work; return cur }
            val base = { i: Int -> paths[i].substringAfterLast('/') }
            // Several files (a .cue and its tracks) refer to each other by name, so they can't be renamed: if any
            // name is taken there, the game keeps a folder of its own instead. One file just gets a free name.
            val taken = disk.children(target).keys.map { it.lowercase() }.toSet()
            if (keep.size == 1 || keep.none { base(it).lowercase() in taken }) {
                val moved = runCatching { keep.map { disk.moveTo(refs[it]!!, parent(paths[it]), target, base(it)) } }.getOrNull()
                if (moved != null) {
                    runCatching { disk.delete(work) }
                    val m0 = moved[keep.indexOf(main)]
                    b.j.put("path", disk.label(m0)); b.j.put("final", m0); b.j.put("finals", JSONArray(moved)); b.j.remove("work"); b.j.remove("have")
                    known.delete()
                    return
                }
            }
        }
        val final = disk.rename(work, name)
        b.j.put("path", disk.label(final)); b.j.put("final", final); b.j.remove("work"); b.j.remove("have")
        known.delete()
    }

    companion object {
        // Folders a game must keep: console dumps that are a folder tree, and PC games.
        private val TREE_DIRS = setOf("ps3_game", "usrdir", "sce_sys", "sce_module", "exefs", "romfs", "ps3_update")
        private val PROGRAM = setOf("exe", "dll", "bat", "cmd", "sh", "x86_64", "x86", "so", "dylib", "app", "jar", "appimage", "msi", "love")
        // Files no front end or emulator needs, which only clutter a ROM folder and clash between games.
        private val JUNK = setOf("txt", "nfo", "diz", "url", "sfv", "md5", "sha1", "sha256", "db", "lnk", "htm", "html", "ds_store")
        // The file a front end should list: a playlist or a disc's index before the data it points to.
        private val MAIN = listOf("m3u", "cue", "gdi", "ccd", "mds", "toc", "chd", "rvz", "cso", "iso")
        /**
         * Whether a game's files can go loose into a platform folder: which to keep, and the one to list. Null when
         * the game needs its own folder: a PC game, a folder-tree dump, two files with one name, or nothing to keep.
         * The same rules as the desktop app's flatPlan.
         */
        fun flatPlan(paths: Array<String>, sizes: LongArray): Pair<List<Int>, Int>? {
            fun ext(p: String) = p.substringAfterLast('/').let { n -> if ('.' in n) n.substringAfterLast('.').lowercase() else "" }
            val segs = paths.map { it.lowercase().split('/') }
            if (segs.any { s -> s.dropLast(1).any { it in TREE_DIRS } }) return null
            val top = segs.filter { it.size > 1 }.map { it[it.size - 2] }.toSet()
            if ("code" in top && "content" in top && "meta" in top) return null
            if (paths.any { ext(it) in PROGRAM }) return null
            val keep = paths.indices.filter { i -> val n = paths[i].substringAfterLast('/'); ext(n) !in JUNK && !n.startsWith(".") && !n.equals("thumbs.db", true) }
            if (keep.isEmpty() || keep.size > 200) return null
            if (keep.map { paths[it].substringAfterLast('/').lowercase() }.toSet().size != keep.size) return null
            fun rank(i: Int) = MAIN.indexOf(ext(paths[i])).let { if (it < 0) MAIN.size else it }
            return keep to keep.sortedWith(compareBy<Int> { rank(it) }.thenByDescending { sizes[it] }).first()
        }

        private val LIVE = setOf("queued", "scanning", "running", "finishing")
        private const val HEAD = 44
        private const val PACK = 16L shl 20
        private const val MAX_FRAMES = 2000
        fun hex(b: ByteArray): String { val d = "0123456789abcdef"; val o = CharArray(b.size * 2); for (i in b.indices) { o[i * 2] = d[(b[i].toInt() shr 4) and 15]; o[i * 2 + 1] = d[b[i].toInt() and 15] }; return String(o) }
        fun unhex(s: String) = ByteArray(s.length / 2) { ((Character.digit(s[it * 2], 16) shl 4) + Character.digit(s[it * 2 + 1], 16)).toByte() }
        fun checkPath(p: String) { if (p.isEmpty() || p.contains('\\') || p.split('/').any { it.isEmpty() || it == "." || it == ".." || it.any { c -> c < ' ' } }) throw Fatal("The server sent an unsafe path: $p") }
        fun folderName(s: String) = s.replace(Regex("[<>:\"/\\\\|?*\\x00-\\x1f]"), " ").replace(Regex("\\s+"), " ").trim().trimEnd('.', ' ').take(120).ifEmpty { "Game" }
    }
}
