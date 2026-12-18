package io.github.frameender.alexandarr

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import org.json.JSONArray
import org.json.JSONObject
import java.security.KeyStore
import java.util.UUID
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/** What the app remembers. API keys are encrypted with a key that never leaves the phone's keystore. */
class Config(c: Context) {
    private val p = c.getSharedPreferences("config", Context.MODE_PRIVATE)
    private val servers: JSONObject get() = JSONObject(p.getString("servers", "{}")!!)

    var current: String?
        get() = p.getString("current", null)?.takeIf { servers.has(it) }
        set(v) = p.edit().putString("current", v).apply()
    var downloadDir: String
        get() = p.getString("downloadDir", "")!!
        set(v) = p.edit().putString("downloadDir", v).apply()
    var connections: Int
        get() = p.getInt("connections", 4)
        set(v) = p.edit().putInt("connections", v.coerceIn(1, 16)).apply()
    var updateRepo: String
        get() = p.getString("updateRepo", Updater.DEFAULT)!!
        set(v) = p.edit().putString("updateRepo", v).apply()
    var autoCheck: Boolean
        get() = p.getBoolean("autoCheck", true)
        set(v) = p.edit().putBoolean("autoCheck", v).apply()
    /** Use a second screen when there is one, such as the AYN Thor's lower screen. */
    var dual: Boolean
        get() = p.getBoolean("dual", false)
        set(v) = p.edit().putBoolean("dual", v).apply()
    var swapScreens: Boolean
        get() = p.getBoolean("swapScreens", false)
        set(v) = p.edit().putBoolean("swapScreens", v).apply()
    /** Hide the status and navigation bars, so the app fills the screen. A swipe from the edge shows them for a moment. */
    /** Folders by platform, as the page sets them: a preset, the folder for each platform, and whether single files go in directly. */
    var saves: String
        get() = p.getString("saves", "") ?: ""
        set(v) = p.edit().putString("saves", v).apply()
    var folders: String
        get() = p.getString("folders", "") ?: ""
        set(v) = p.edit().putString("folders", v).apply()
    var fullScreen: Boolean
        get() = p.getBoolean("fullScreen", true)
        set(v) = p.edit().putBoolean("fullScreen", v).apply()

    private fun secret(): SecretKey {
        val ks = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        (ks.getKey("alexandarr", null) as? SecretKey)?.let { return it }
        return KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore").apply {
            init(KeyGenParameterSpec.Builder("alexandarr", KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM).setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE).build())
        }.generateKey()
    }
    private fun lock(s: String): String { val c = Cipher.getInstance("AES/GCM/NoPadding").apply { init(Cipher.ENCRYPT_MODE, secret()) }; return Base64.encodeToString(c.iv + c.doFinal(s.toByteArray()), Base64.NO_WRAP) }
    private fun unlock(s: String): String = runCatching { val b = Base64.decode(s, Base64.NO_WRAP); String(Cipher.getInstance("AES/GCM/NoPadding").apply { init(Cipher.DECRYPT_MODE, secret(), GCMParameterSpec(128, b, 0, 12)) }.doFinal(b, 12, b.size - 12)) }.getOrDefault("")

    fun server(id: String?): Server? = id?.let { servers.optJSONObject(it) }?.let { Server(it.getString("url"), it.getString("fingerprint"), unlock(it.getString("key"))) }

    fun add(url: String, fingerprint: String, key: String, name: String, username: String): String {
        val all = servers
        val id = all.keys().asSequence().firstOrNull { all.getJSONObject(it).let { s -> s.getString("url") == url && s.getString("username") == username } } ?: UUID.randomUUID().toString()
        all.put(id, JSONObject().put("url", url).put("fingerprint", fingerprint).put("key", lock(key)).put("name", name).put("username", username))
        p.edit().putString("servers", all.toString()).putString("current", id).apply()
        return id
    }
    fun forget(id: String) { val all = servers; all.remove(id); p.edit().putString("servers", all.toString()).apply() }
    fun list(): JSONObject {
        val all = servers
        val l = JSONArray()
        for (id in all.keys()) { val s = all.getJSONObject(id); l.put(JSONObject().put("id", id).put("url", s.getString("url")).put("name", s.getString("name")).put("username", s.getString("username")).put("fingerprint", s.getString("fingerprint"))) }
        return JSONObject().put("current", current ?: JSONObject.NULL).put("list", l)
    }
}
