package io.github.frameender.alexandarr

import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageInstaller
import android.net.Uri
import android.os.Build
import android.provider.Settings
import android.widget.Toast
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.Request
import org.json.JSONObject

/** Finds releases in any GitHub, Gitea or Forgejo repository, and installs the APK in them. */
object Updater {
    const val DEFAULT = "https://github.com/FrameEnder/Alexandarr"
    data class Repo(val origin: String, val owner: String, val name: String) { val url get() = "$origin/$owner/$name" }
    data class Release(val version: String, val notes: String, val page: String, val apk: String?)

    fun parse(text: String): Repo {
        var t = text.trim()
        if (Regex("[\\w.-]+/[\\w.-]+").matches(t)) t = "https://github.com/$t"
        val u = t.toHttpUrlOrNull() ?: throw Fatal("Enter the full address of a repository, such as https://github.com/owner/name.")
        val s = u.pathSegments.filter { it.isNotEmpty() }
        if (s.size < 2 || s.take(2).any { !Regex("[\\w.-]+").matches(it) }) throw Fatal("That address has no repository in it. It should look like https://github.com/owner/name.")
        if (!u.isHttps && !Net.isPrivate(u.host)) throw Fatal("Updates need an https:// address. Plain http:// works only for a server on your own network.")
        return Repo(u.newBuilder().encodedPath("/").query(null).fragment(null).build().toString().trimEnd('/'), s[0], s[1].removeSuffix(".git"))
    }

    fun newer(a: String, b: String): Boolean {
        val (x, y) = listOf(a, b).map { v -> v.removePrefix("v").split('.', '-').map { it.toIntOrNull() ?: 0 } }
        for (i in 0 until maxOf(x.size, y.size)) { val d = x.getOrElse(i) { 0 } - y.getOrElse(i) { 0 }; if (d != 0) return d > 0 }
        return false
    }

    fun latest(repo: String): Release {
        val r = parse(repo)
        val api = if (r.origin == "https://github.com") "https://api.github.com/repos/${r.owner}/${r.name}" else "${r.origin}/api/v1/repos/${r.owner}/${r.name}"
        Net.plain.newCall(Request.Builder().url("$api/releases/latest").header("Accept", "application/json").header("User-Agent", "Alexandarr").build()).execute().use { a ->
            when {
                a.code == 404 -> throw Fatal("That repository has no releases, or it is private.")
                a.code == 403 || a.code == 429 -> throw Fatal("The repository is limiting requests right now. Try again in an hour.")
                !a.isSuccessful -> throw Fatal("The repository answered ${a.code}.")
            }
            val j = JSONObject(a.body!!.string())
            val tag = j.getString("tag_name")
            val files = j.optJSONArray("assets")
            val apk = (0 until (files?.length() ?: 0)).map { files!!.getJSONObject(it).getString("name") }.firstOrNull { it.endsWith(".apk") }
            return Release(tag.removePrefix("v"), j.optString("body"), "${r.url}/releases/tag/$tag", apk?.let { "${r.url}/releases/download/$tag/$it" })
        }
    }

    /** Streams the APK into the system installer. Android itself refuses one signed with a different key. */
    fun install(c: Context, rel: Release, progress: (Double) -> Unit) {
        val url = rel.apk ?: throw Fatal("That release has no APK.")
        if (!c.packageManager.canRequestPackageInstalls()) {
            c.startActivity(Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:${c.packageName}")).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
            throw Fatal("Allow Alexandarr to install apps, then press the button again.")
        }
        val pi = c.packageManager.packageInstaller
        val p = PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL).apply { setAppPackageName(c.packageName) }
        val id = pi.createSession(p)
        pi.openSession(id).use { s ->
            try {
                Net.plain.newCall(Request.Builder().url(url).header("User-Agent", "Alexandarr").build()).execute().use { r ->
                    if (!r.isSuccessful) throw Fatal("The download answered ${r.code}.")
                    val size = r.body!!.contentLength()
                    s.openWrite("app", 0, size).use { o ->
                        val b = ByteArray(1 shl 16); var at = 0L; var told = 0L
                        r.body!!.byteStream().use { i -> while (true) { val n = i.read(b); if (n < 0) break; o.write(b, 0, n); at += n; if (size > 0 && at - told > size / 100) { told = at; progress(at.toDouble() / size) } } }
                        s.fsync(o)
                    }
                }
            } catch (e: Throwable) { s.abandon(); throw e }
            val flags = PendingIntent.FLAG_UPDATE_CURRENT or if (Build.VERSION.SDK_INT >= 31) PendingIntent.FLAG_MUTABLE else 0
            s.commit(PendingIntent.getBroadcast(c, id, Intent(c, InstallReceiver::class.java), flags).intentSender)
        }
    }
}

class InstallReceiver : BroadcastReceiver() {
    override fun onReceive(c: Context, i: Intent) {
        when (i.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE)) {
            PackageInstaller.STATUS_PENDING_USER_ACTION -> {
                @Suppress("DEPRECATION") val ask = i.getParcelableExtra<Intent>(Intent.EXTRA_INTENT) ?: return
                c.startActivity(ask.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
            }
            PackageInstaller.STATUS_SUCCESS, PackageInstaller.STATUS_FAILURE_ABORTED -> {}
            PackageInstaller.STATUS_FAILURE_CONFLICT, PackageInstaller.STATUS_FAILURE_INCOMPATIBLE -> Toast.makeText(c, "Android refused the update: it was signed with a different key than this app.", Toast.LENGTH_LONG).show()
            else -> Toast.makeText(c, "The update wasn't installed: ${i.getStringExtra(PackageInstaller.EXTRA_STATUS_MESSAGE)}", Toast.LENGTH_LONG).show()
        }
    }
}
