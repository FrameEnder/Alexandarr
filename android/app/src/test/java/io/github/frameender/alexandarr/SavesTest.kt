package io.github.frameender.alexandarr

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Test
import java.io.File
import java.nio.file.Files
import java.security.MessageDigest
import java.util.Base64

class SavesTest {
    @Test fun findsHashesAndWritesSaveFiles() {
        val dir = Files.createTempDirectory("alx-saves").toFile()
        File(dir, "mGBA").mkdir()
        File(dir, "mGBA/Pocket Comet (Europe).srm").writeText("save")
        File(dir, "Pocket Comet (Europe).png").writeText("picture")
        File(dir, "Other.srm").writeText("other")
        val s = Saves(FileDisk())
        val l = s.list(JSONArray().put(JSONObject().put("key", "saves").put("root", dir.path).put("match", "^(?:Pocket Comet \\(Europe\\))\\.(?:srm|sav)$")))
        assertEquals(1, l.length())
        assertEquals("saves/mGBA/Pocket Comet (Europe).srm", l.getJSONObject(0).getString("path"))
        assertEquals(Transfers.hex(MessageDigest.getInstance("SHA-256").digest("save".toByteArray())), l.getJSONObject(0).getString("sha"))
        assertEquals(3, s.list(JSONArray().put(JSONObject().put("key", "").put("root", dir.path).put("match", JSONObject.NULL))).length())
        s.write(dir.path, "Cards/Mcd001.ps2", Base64.getEncoder().encodeToString("a longer card".toByteArray()))
        s.write(dir.path, "Cards/Mcd001.ps2", Base64.getEncoder().encodeToString("card".toByteArray()))
        assertEquals("card", File(dir, "Cards/Mcd001.ps2").readText())
        assertEquals(Base64.getEncoder().encodeToString("card".toByteArray()), s.read(dir.path, "cards/mcd001.ps2"))
        assertThrows(Fatal::class.java) { s.write(dir.path, "../escape.srm", "") }
        dir.deleteRecursively()
    }
}
