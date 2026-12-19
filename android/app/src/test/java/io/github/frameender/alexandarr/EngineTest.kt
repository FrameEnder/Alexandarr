package io.github.frameender.alexandarr

import org.json.JSONArray
import org.json.JSONObject
import org.junit.AfterClass
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertFalse
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.BeforeClass
import org.junit.Test
import java.io.File
import java.io.RandomAccessFile
import java.nio.file.Files
import kotlin.random.Random

/** Moves real files through a real server. ALEXANDARR_BIN points at the server binary. */
class EngineTest {
    companion object {
        private val bin = System.getenv("ALEXANDARR_BIN")
        private val dir: File = Files.createTempDirectory("alx").toFile()
        private const val PORT = 17667
        private var proc: Process? = null
        private lateinit var server: Server

        @BeforeClass @JvmStatic fun boot() {
            assumeTrue("needs the server", bin != null)
            proc = ProcessBuilder(bin).inheritIO().apply { environment().putAll(mapOf("ALEXANDARR_DATA" to "$dir/data", "ALEXANDARR_LIBRARY" to "$dir/lib", "ALEXANDARR_PORT" to "$PORT", "ALEXANDARR_ADMIN_USER" to "bob", "ALEXANDARR_ADMIN_PASSWORD" to "correct-horse", "ALEXANDARR_LOG" to "error")) }.start()
            val p = (1..100).firstNotNullOf { runCatching { Net.probe("127.0.0.1:$PORT") }.getOrElse { Thread.sleep(100); null } }
            assertFalse(p.getBoolean("trusted"))
            assertEquals(95, p.getString("fingerprint").length)
            val at = Server(p.getString("url"), p.getString("fingerprint"), "")
            server = at.copy(key = Net.json(at, "POST", "/auth/login", JSONObject().put("username", "bob").put("password", "correct-horse").put("want", "key")).getString("api_key"))
        }
        @AfterClass @JvmStatic fun stop() { proc?.destroyForcibly(); dir.deleteRecursively() }
    }

    private fun engine(n: String, lanes: Int = 4) = Transfers(File(dir, n), FileDisk(), { server }, { lanes }, {})
    private fun info(e: Transfers) = e.list("s").getJSONObject(0)
    private fun settle(e: Transfers): JSONObject { repeat(6000) { val t = info(e); if (t.getString("state") == "done") return t; if (t.getString("state") == "error") throw AssertionError(t.getString("error")); Thread.sleep(10) }; throw AssertionError("too slow: ${info(e)}") }
    private fun tree(f: File) = f.walkTopDown().filter { it != f }.associate { it.relativeTo(f).path to if (it.isDirectory) "dir" else it.readBytes().contentHashCode().toString() }

    @Test fun roundTripPauseResumeAndRepair() {
        val src = File(dir, "Pocket Quest").apply { File(this, "a/b").mkdirs(); File(this, "empty").mkdir() }
        File(src, "big.bin").writeBytes(Random.nextBytes(70_000_000))
        File(src, "zero").writeText("")
        repeat(1500) { File(src, "a/b/ü $it.dat").writeBytes(Random.nextBytes(it % 400)) }
        val up = engine("up").also { it.upload("s", src.path, src.name, 0, "", JSONObject()) }
        val v = settle(up)

        val out = File(dir, "out").apply { mkdir() }
        val a = engine("down", 1)
        val id = a.download("s", v.getLong("version_id"), v.getLong("game_id"), "Pocket Quest", out.path)
        while (info(a).getLong("done") < 25_000_000) Thread.sleep(2)
        a.pause(id)
        assertEquals("paused", info(a).getString("state"))
        RandomAccessFile(File(out, "Pocket Quest.alxpart/big.bin"), "rw").use { it.seek(99); it.write(1); it.write(2); it.write(3) }
        val b = engine("down")
        b.resume(id)
        settle(b)
        assertEquals(tree(src), tree(File(out, "Pocket Quest")))
        assertEquals(listOf("Pocket Quest"), out.list()!!.toList())

        val c = engine("cancel", 1)
        val gone = c.download("s", v.getLong("version_id"), 1, "Pocket Quest", File(dir, "out2").apply { mkdir() }.path)
        while (info(c).getLong("done") < 1) Thread.sleep(2)
        c.remove(gone)
        assertEquals(0, File(dir, "out2").list()!!.size)
    }

    @Test fun newVersionOnlySendsWhatChanged() {
        val src = File(dir, "Patch Quest").apply { mkdirs() }
        File(src, "data.pak").writeBytes(Random.nextBytes(40_000_000))
        File(src, "run.txt").writeText("v1")
        val e = engine("v1")
        e.upload("s", src.path, src.name, 0, "", JSONObject())
        val first = settle(e)
        File(src, "run.txt").writeText("v2, patched")
        val f = engine("v2")
        f.upload("s", src.path, src.name, 0, "", JSONObject().put("label", "Patch").put("game_id", first.getLong("game_id")))
        val up = settle(f)
        val versions = Net.json(server, "GET", "/games/${first.getLong("game_id")}").getJSONArray("versions")
        val v = (0 until versions.length()).map { versions.getJSONObject(it) }.first { it.getLong("id") == up.getLong("version_id") }
        assertTrue("reused ${v.getLong("reused")}", v.getLong("reused") >= 40_000_000)
    }

    @Test fun batchKeepsItsOrderAndCancelsAsOne() {
        val d = File(dir, "roms").apply { mkdir() }
        fun rom(n: String, size: Int) = File(d, n).apply { writeBytes(Random.nextBytes(size)) }.path
        val e = engine("batch")
        val jobs = (0 until 25).map { i -> e.job("s", rom("Pocket Game $i (USA).gba", 3000), "g$i", 3000, "", JSONObject()) } +
            e.job("s", JSONObject().put("name", "Two Discs").put("items", org.json.JSONArray(listOf(JSONObject().put("path", "1.bin").put("from", rom("a.bin", 9_000_000)), JSONObject().put("path", "d2/1.bin").put("from", rom("b.bin", 50))))).toString(), "Two Discs", 0, "", JSONObject())
        val ids = e.uploadAll(jobs)
        val t0 = System.currentTimeMillis()
        fun all() = e.list("s").let { l -> (0 until l.length()).map { l.getJSONObject(it) } }
        while (all().any { it.getString("state") != "done" }) { all().firstOrNull { it.getString("state") == "error" }?.let { throw AssertionError(it) }; check(System.currentTimeMillis() - t0 < 60000); Thread.sleep(20) }
        val games = ids.map { id -> all().first { it.getString("id") == id }.getLong("game_id") }
        assertEquals(games.sorted(), games)
        assertEquals("Game Boy Advance", Net.json(server, "GET", "/games/${games[0]}").getString("platform"))
        val m = Net.json(server, "GET", "/versions/${all().first { it.getString("id") == ids.last() }.getLong("version_id")}/manifest")
        assertEquals("d2/1.bin", m.getJSONArray("files").getJSONObject(1).getString("path"))
        val before = Net.json(server, "GET", "/games?per_page=1").getInt("total")
        val f = engine("batch2")
        f.act(f.uploadAll((0 until 25).map { i -> f.job("s", File(d, "Pocket Game $i (USA).gba").path, "g", 0, "", JSONObject()) }), "cancel")
        assertEquals(0, f.list("s").length())
        assertTrue(Net.json(server, "GET", "/games?per_page=1").getInt("total") - before <= 1)
    }

    @Test fun singleFileGoesIntoItsPlatformFolder() {
        val rom = File(dir, "Pocket Hero (USA).gba").apply { writeBytes(Random.nextBytes(300_000)) }
        val up = engine("flatup").also { it.upload("s", rom.path, rom.name, 0, "", JSONObject()) }
        val v = settle(up)
        val disk = FileDisk()
        val gba = disk.ensure(File(dir, "roms2").path, "gba/../..//x:y")
        assertEquals(File(dir, "roms2/gba/x y").path, gba)
        val target = disk.ensure(File(dir, "roms2").path, "gba")
        val a = engine("flat1"); a.download("s", v.getLong("version_id"), v.getLong("game_id"), "Pocket Hero", target, true)
        assertEquals(File(target, "Pocket Hero (USA).gba").path, settle(a).getString("path"))
        val b = engine("flat2"); b.download("s", v.getLong("version_id"), v.getLong("game_id"), "Pocket Hero", target, true)
        assertEquals(File(target, "Pocket Hero (USA) (2).gba").path, settle(b).getString("path"))
        assertEquals(setOf("Pocket Hero (USA).gba", "Pocket Hero (USA) (2).gba", "x y"), File(target).list()!!.toSet())
        assertTrue(File(target, "Pocket Hero (USA).gba").readBytes().contentEquals(rom.readBytes()))
    }

    @Test fun discGameGoesLooseAndDeletesOnlyItsFiles() {
        val src = File(dir, "Disc Quest").apply { mkdirs() }
        File(src, "Disc Quest (USA).cue").writeText("FILE \"Disc Quest (USA) (Track 1).bin\" BINARY\n")
        File(src, "Disc Quest (USA) (Track 1).bin").writeBytes(Random.nextBytes(200_000))
        File(src, "readme.txt").writeText("hi")
        val v = settle(engine("discup").also { it.upload("s", src.path, src.name, 0, "", JSONObject()) })
        val psx = File(dir, "roms3/psx").apply { mkdirs() }
        File(psx, "Other Game.chd").writeText("not ours")
        val a = engine("disc1"); a.download("s", v.getLong("version_id"), v.getLong("game_id"), "Disc Quest", psx.path, true)
        val got = settle(a)
        assertEquals(File(psx, "Disc Quest (USA).cue").path, got.getString("path"))
        assertEquals(setOf("Disc Quest (USA).cue", "Disc Quest (USA) (Track 1).bin", "Other Game.chd"), psx.list()!!.toSet())
        // Again: the names are taken, so this copy keeps a folder of its own.
        val b = engine("disc2"); b.download("s", v.getLong("version_id"), v.getLong("game_id"), "Disc Quest", psx.path, true)
        assertEquals(File(psx, "Disc Quest").path, settle(b).getString("path"))
        a.deleteFiles(got.getString("id"))
        assertEquals(setOf("Disc Quest", "Other Game.chd"), psx.list()!!.toSet())
    }

    @Test fun gamesDeletedByHandDropOffTheList() {
        val roms = File(dir, "recheck/psx").apply { mkdirs() }
        val one = File(roms, "Solo.chd").apply { writeText("x") }; val cue = File(roms, "Duo.cue").apply { writeText("x") }; val bin = File(roms, "Duo.bin").apply { writeText("x") }
        val e = engine("recheck")
        val a = e.link("s", listOf(JSONObject().put("version_id", 1).put("game_id", 1).put("title", "Solo").put("size", 1).put("label", one.path).put("ref", one.path))).first()
        val b = e.link("s", listOf(JSONObject().put("version_id", 2).put("game_id", 2).put("title", "Duo").put("size", 2).put("label", cue.path).put("ref", cue.path).put("refs", JSONArray(listOf(cue.path, bin.path))))).first()
        assertEquals(0, e.recheck())
        one.delete(); bin.delete()
        assertEquals(2, e.recheck())
        val l = e.list("s").let { j -> (0 until j.length()).map { j.getJSONObject(it) } }
        assertFalse(l.any { it.getString("id") == a })
        assertEquals(1, l.first { it.getString("id") == b }.getInt("missing"))
        cue.delete(); e.recheck()
        assertEquals(0, e.list("s").length())
    }

    @Test fun pcGamesAndFolderDumpsKeepTheirFolder() {
        val z = LongArray(4) { it.toLong() }
        assertNull(Transfers.flatPlan(arrayOf("Game/game.exe", "Game/data.pak"), z))
        assertNull(Transfers.flatPlan(arrayOf("BLUS30001/PS3_GAME/USRDIR/EBOOT.BIN", "BLUS30001/PS3_DISC.SFB"), z))
        assertNull(Transfers.flatPlan(arrayOf("Disc 1/Track 01.bin", "Disc 2/Track 01.bin"), z))
        assertEquals(listOf(0, 1, 2) to 2, Transfers.flatPlan(arrayOf("Saga (Disc 1).chd", "Saga (Disc 2).chd", "Saga.m3u", "Saga.nfo"), z))
    }

    @Test fun anotherCertificateIsRefused() {
        val bad = server.copy(fingerprint = server.fingerprint.reversed())
        val e = assertThrows(java.io.IOException::class.java) { Net.json(bad, "GET", "/me") }
        assertTrue(Net.explain(e).contains("certificate has changed"))
    }
}

class UpdaterTest {
    @Test fun repositories() {
        assertEquals("https://github.com/FrameEnder/Alexandarr", Updater.parse("https://github.com/FrameEnder/Alexandarr/settings").url)
        assertEquals("https://github.com/me/fork", Updater.parse("me/fork").url)
        assertEquals("http://100.79.235.78:3769/me/fork", Updater.parse("http://100.79.235.78:3769/me/fork.git").url)
        for (bad in listOf("", "github.com", "http://example.org/a/b", "https://github.com/one")) assertThrows(Fatal::class.java) { Updater.parse(bad) }
    }
    @Test fun versions() { assertTrue(Updater.newer("v0.1.10", "0.1.9")); assertFalse(Updater.newer("0.1.9", "0.1.9")); assertFalse(Updater.newer("0.1.2", "0.1.10")) }
    @Test fun paths() { Transfers.checkPath("a/b.txt"); for (p in listOf("../x", "/x", "a//b", "", "a/../b", "a\\b")) assertThrows(Fatal::class.java) { Transfers.checkPath(p) } }
}
