package io.github.frameender.alexandarr

import org.json.JSONObject
import org.junit.AfterClass
import org.junit.Assert.assertEquals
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
