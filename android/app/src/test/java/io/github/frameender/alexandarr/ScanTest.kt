package io.github.frameender.alexandarr

import org.junit.Assert.assertEquals
import org.junit.Test
import java.io.File
import java.nio.file.Files
import java.security.MessageDigest
import kotlin.random.Random

class ScanTest {
    private fun sha(b: ByteArray, a: String = "SHA-256") = MessageDigest.getInstance(a).digest(b)
    @Test fun onlyMatchingFilesAreFullyHashed() {
        val dir = Files.createTempDirectory("alx-scan").toFile()
        val chunk = 1024L
        val rom = Random.nextBytes(2500); val sfc = Random.nextBytes(300)
        File(dir, "a/b").mkdirs()
        File(dir, "a/b/game.gba").writeBytes(rom)
        File(dir, "same-size.bin").writeBytes(Random.nextBytes(2500))
        File(dir, "Tale.sfc").writeBytes(sfc)
        val parts = (0 until 3).map { sha(rom.copyOfRange(it * 1024, minOf(2500, (it + 1) * 1024))) }
        val whole = Transfers.hex(sha(parts.reduce { a, b -> a + b }))
        val out = Scan(FileDisk()).run(listOf(dir.path), chunk, mapOf(2500L to setOf(Transfers.hex(parts[0]))), setOf(300L)) {}
        val got = (0 until out.length()).map { out.getJSONObject(it) }.associate { it.getString("path").removePrefix(dir.path + "/") to (it.optString("whole").ifEmpty { it.optString("sha1") }) }
        assertEquals(mapOf("a/b/game.gba" to whole, "Tale.sfc" to Transfers.hex(sha(sfc, "SHA-1"))), got)
        dir.deleteRecursively()
    }
}
