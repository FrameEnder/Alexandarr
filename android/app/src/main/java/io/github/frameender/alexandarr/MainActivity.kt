package io.github.frameender.alexandarr

import android.Manifest
import android.annotation.SuppressLint
import android.app.Activity
import android.content.Intent
import android.graphics.Color
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.util.Base64
import android.view.ViewGroup
import android.view.WindowInsets
import android.webkit.JavascriptInterface
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayInputStream
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors
import java.util.concurrent.SynchronousQueue

class MainActivity : Activity() {
    private lateinit var web: WebView
    private val app get() = application as App
    private val pool = Executors.newCachedThreadPool()
    private val results = ConcurrentHashMap<Int, SynchronousQueue<List<Uri>>>()
    private val picks = ConcurrentHashMap<String, Triple<String, String, Long>>()
    private var release: Updater.Release? = null
    private var codes = 100

    @SuppressLint("SetJavaScriptEnabled", "JavascriptInterface")
    override fun onCreate(state: Bundle?) {
        super.onCreate(state)
        if (BuildConfig.DEBUG) WebView.setWebContentsDebuggingEnabled(true)
        web = WebView(this).apply {
            setBackgroundColor(Color.parseColor("#131A2A"))
            settings.javaScriptEnabled = true
            settings.domStorageEnabled = true
            settings.allowFileAccess = false
            settings.allowContentAccess = false
            settings.textZoom = 100
            webViewClient = Client()
            webChromeClient = WebChromeClient()
            addJavascriptInterface(Bridge(), "AlexNative")
        }
        val root = FrameLayout(this).apply { setBackgroundColor(Color.parseColor("#0C111D")); addView(web, ViewGroup.LayoutParams(-1, -1)) }
        root.setOnApplyWindowInsetsListener { v, i ->
            if (Build.VERSION.SDK_INT >= 30) { val b = i.getInsets(WindowInsets.Type.systemBars() or WindowInsets.Type.displayCutout() or WindowInsets.Type.ime()); v.setPadding(b.left, b.top, b.right, b.bottom) }
            else @Suppress("DEPRECATION") v.setPadding(i.systemWindowInsetLeft, i.systemWindowInsetTop, i.systemWindowInsetRight, i.systemWindowInsetBottom)
            if (Build.VERSION.SDK_INT >= 30) WindowInsets.CONSUMED else @Suppress("DEPRECATION") i.consumeSystemWindowInsets()
        }
        setContentView(root)
        app.listener = { event("transfers", app.transfers.list(app.config.current).toString()) }
        web.loadUrl("https://$HOST/")
        app.transfers.next()
    }
    override fun onDestroy() { app.listener = null; web.destroy(); pool.shutdown(); super.onDestroy() }
    @Deprecated("Deprecated in Java") override fun onBackPressed() { if (web.canGoBack()) web.goBack() else moveTaskToBack(true) }

    private fun js(s: String) = runOnUiThread { if (!isDestroyed) web.evaluateJavascript(s, null) }
    private fun event(ch: String, json: String) = js("window.__alxEvent&&__alxEvent('$ch',$json)")

    /** The page never touches the network: its files come from the app, and /api goes to the chosen server. */
    private inner class Client : WebViewClient() {
        override fun shouldOverrideUrlLoading(v: WebView, r: WebResourceRequest): Boolean { if (r.url.host == HOST) return false; external(r.url.toString()); return true }
        private fun answer(status: Int, type: String, body: ByteArray, headers: Map<String, String> = emptyMap()) =
            WebResourceResponse(type.substringBefore(';'), if (type.startsWith("text") || type.contains("json") || type.contains("svg")) "utf-8" else null, status, if (status < 400) "OK" else "Error", headers + ("X-Content-Type-Options" to "nosniff"), ByteArrayInputStream(body))
        override fun shouldInterceptRequest(v: WebView, r: WebResourceRequest): WebResourceResponse {
            if (r.url.host != HOST) return answer(403, "text/plain", ByteArray(0))
            val path = r.url.encodedPath ?: "/"
            if (path.startsWith("/api/")) {
                val s = app.config.server(app.config.current) ?: return answer(502, "application/json", "{}".toByteArray())
                return try {
                    Net.send(s, Net.request(s, "GET", path + (r.url.encodedQuery?.let { "?$it" } ?: "")), 600).use { a -> answer(a.code, a.header("Content-Type") ?: "application/octet-stream", a.body!!.bytes(), a.header("Cache-Control")?.let { mapOf("Cache-Control" to it) } ?: emptyMap()) }
                } catch (e: Exception) { answer(502, "application/json", JSONObject().put("error", JSONObject().put("code", "offline").put("message", Net.explain(e))).toString().toByteArray()) }
            }
            val name = path.trimStart('/').ifEmpty { "index.html" }
            if (name.contains("..")) return answer(404, "text/plain", ByteArray(0))
            return try {
                var b = assets.open(if (name == "native.js") name else "ui/$name").use { it.readBytes() }
                if (name == "index.html") b = String(b).replaceFirst("<head>", "<head><script src=\"./native.js\"></script>").toByteArray()
                val type = when (name.substringAfterLast('.')) { "html" -> "text/html"; "js" -> "text/javascript"; "css" -> "text/css"; "svg" -> "image/svg+xml"; "woff2" -> "font/woff2"; else -> "application/octet-stream" }
                answer(200, type, b, mapOf("Content-Security-Policy" to "default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; object-src 'none'; base-uri 'none'; frame-src 'none'"))
            } catch (_: java.io.IOException) { answer(404, "text/plain", ByteArray(0)) }
        }
    }

    private inner class Bridge {
        @JavascriptInterface fun version(): String = BuildConfig.VERSION_NAME
        @JavascriptInterface fun call(id: Int, fn: String, args: String) {
            pool.execute {
                val (ok, v) = try { true to (run(fn, JSONArray(args)) ?: "null") } catch (e: Throwable) { false to JSONObject.quote(Net.explain(e)) }
                js("__alx($id,$ok,$v)")
            }
        }
    }

    private fun external(u: String) { if (u.startsWith("https://") || u.startsWith("http://")) runCatching { startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(u)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) } }

    /** Opens a system picker and waits for the choice. Called off the main thread. */
    private fun choose(i: Intent): Uri? = chooseAll(i).firstOrNull()
    private fun chooseAll(i: Intent): List<Uri> {
        val code = synchronized(this) { ++codes }
        val q = SynchronousQueue<List<Uri>>()
        results[code] = q
        runOnUiThread { try { startActivityForResult(i.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION), code) } catch (_: android.content.ActivityNotFoundException) { pool.execute { q.put(emptyList()) } } }
        return q.take()
    }
    @Deprecated("Deprecated in Java") override fun onActivityResult(code: Int, result: Int, data: Intent?) {
        val q = results.remove(code) ?: return
        val clip = data?.clipData
        val l = if (result != RESULT_OK || data == null) emptyList() else if (clip != null) (0 until clip.itemCount).map { clip.getItemAt(it).uri } else listOfNotNull(data.data)
        for (u in l) runCatching { contentResolver.takePersistableUriPermission(u, data!!.flags and (Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION)) }
        pool.execute { q.put(l) }
    }
    private fun chooseDownloadDir(): Boolean { val u = choose(Intent(Intent.ACTION_OPEN_DOCUMENT_TREE).addFlags(Intent.FLAG_GRANT_WRITE_URI_PERMISSION)) ?: return false; app.config.downloadDir = u.toString(); return true }
    private fun askToNotify() { if (Build.VERSION.SDK_INT >= 33 && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != android.content.pm.PackageManager.PERMISSION_GRANTED) runOnUiThread { requestPermissions(arrayOf(Manifest.permission.POST_NOTIFICATIONS), 1) } }

    private fun settingsJson() = app.config.run { JSONObject().put("downloadDir", if (downloadDir.isEmpty()) "" else app.disk.label(downloadDir)).put("connections", connections).put("updateRepo", updateRepo).put("autoCheck", autoCheck).toString() }
    private fun check(): Updater.Release = Updater.latest(app.config.updateRepo).also { release = it }

    private fun run(fn: String, a: JSONArray): String? {
        val c = app.config
        when (fn) {
            "request" -> {
                val s = c.server(c.current) ?: throw Fatal("No server is chosen.")
                val path = a.getString(1)
                if (!path.startsWith("/api/v1/")) throw Fatal("Not allowed.")
                val raw = a.optBoolean(3)
                val body = if (a.isNull(2)) null else Net.bytes(if (raw) Base64.decode(a.getString(2), Base64.DEFAULT) else a.getString(2).toByteArray(), !raw)
                return Net.send(s, Net.request(s, a.getString(0), path, body), 3600).use { JSONObject().put("status", it.code).put("body", it.body!!.string()).toString() }
            }
            "servers" -> return c.list().toString()
            "probe" -> return Net.probe(a.getString(0)).toString()
            "connect" -> {
                val o = a.getJSONObject(0)
                val url = o.getString("url")
                val fp = o.optString("fingerprint")
                val at = Server(url, fp, "")
                val key = o.optString("apiKey").ifEmpty { Net.json(at, "POST", "/auth/login", JSONObject().put("username", o.optString("username")).put("password", o.optString("password")).put("want", "key").put("device", "${Build.MANUFACTURER} ${Build.MODEL}")).getString("api_key") }
                val me = Net.json(Server(url, fp, key), "GET", "/me")
                c.add(url, fp, key, Net.json(at, "GET", "/server").getString("name"), me.getString("username"))
                app.transfers.next()
            }
            "useServer" -> { c.current = if (a.isNull(0)) null else a.getString(0); app.listener?.invoke() }
            "forgetServer" -> c.forget(a.getString(0))
            "pick" -> {
                val kind = a.getString(0)
                val one = { ref: String, name: String, folder: Boolean, files: Int, size: Long, dir: String ->
                    val t = UUID.randomUUID().toString()
                    picks[t] = Triple(ref, name, size)
                    JSONObject().put("token", t).put("name", name).put("kind", if (folder) "folder" else "file").put("files", files).put("size", size).put("dir", dir)
                }
                picks.clear()
                if (kind == "files") {
                    val l = chooseAll(Intent(Intent.ACTION_OPEN_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE).setType("*/*").putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true))
                    // Android remembers access to about 500 single files per app, but to a folder as one.
                    if (l.size > 400) throw Fatal("That's too many files to pick one by one. Use \"Choose a folder of ROMs\" for these.")
                    return JSONArray(l.map { u -> app.disk.scan(u.toString()).let { one(u.toString(), it.name, false, 1, it.size, "") } }).toString()
                }
                val u = choose(Intent(Intent.ACTION_OPEN_DOCUMENT_TREE)) ?: return "[]"
                val l = app.disk.scan(u.toString())
                if (kind == "folder") return JSONArray(listOf(one(u.toString(), l.name, true, l.files.size, l.size, ""))).toString()
                return JSONArray(l.files.map { f -> one(f.ref, f.path.substringAfterLast('/'), false, 1, f.size, f.path.substringBeforeLast('/', "")) }).toString()
            }
            "startUploads" -> {
                val l = a.getJSONArray(0)
                val from = { t: String -> picks[t] ?: throw Fatal("Choose the files or the folder again.") }
                val made = (0 until l.length()).map { i ->
                    val o = l.getJSONObject(i)
                    val items = o.getJSONArray("items")
                    val opts = JSONObject().put("title", o.optString("title")).put("label", o.optString("label")).put("platform", o.optString("platform")).put("game_id", o.opt("game_id") ?: JSONObject.NULL)
                    if (items.length() == 1) from(items.getJSONObject(0).getString("token")).let { p -> app.transfers.job(c.current!!, p.first, p.second, p.third, o.optString("title"), opts) }
                    else {
                        val set = JSONArray((0 until items.length()).map { k -> val x = items.getJSONObject(k); JSONObject().put("path", x.getString("path")).put("from", from(x.getString("token")).first) })
                        app.transfers.job(c.current!!, JSONObject().put("name", o.getString("name")).put("items", set).toString(), o.getString("name"), o.optLong("size"), o.optString("title"), opts)
                    }
                }
                askToNotify()
                picks.clear()
                app.transfers.uploadAll(made)
            }
            "startDownload" -> {
                val o = a.getJSONObject(0)
                if (contentResolver.persistedUriPermissions.none { it.uri.toString() == c.downloadDir && it.isWritePermission } && !chooseDownloadDir()) throw Fatal("Choose a folder for downloads first.")
                askToNotify()
                return JSONObject.quote(app.transfers.download(c.current!!, o.getLong("version_id"), o.getLong("game_id"), o.getString("title"), c.downloadDir))
            }
            "transfers" -> return app.transfers.list(c.current).toString()
            "transferAction" -> {
                if (a.getString(1) == "open") throw Fatal("It is in ${app.disk.label(c.downloadDir)}.")
                val ids = a.optJSONArray(0)
                app.transfers.act(if (ids == null) listOf(a.getString(0)) else (0 until ids.length()).map { ids.getString(it) }, a.getString(1))
            }
            "settings" -> return settingsJson()
            "setSettings" -> { val o = a.getJSONObject(0); if (o.has("connections")) c.connections = o.getInt("connections"); if (o.has("updateRepo")) { c.updateRepo = Updater.parse(o.getString("updateRepo")).url; release = null }; if (o.has("autoCheck")) c.autoCheck = o.getBoolean("autoCheck"); return settingsJson() }
            "pickDownloadDir" -> { chooseDownloadDir(); return settingsJson() }
            "checkUpdate" -> { val r = check(); return JSONObject().put("current", BuildConfig.VERSION_NAME).put("latest", r.version).put("available", Updater.newer(r.version, BuildConfig.VERSION_NAME)).put("notes", r.notes).put("page", r.page).toString() }
            "installUpdate" -> Updater.install(this, release ?: check()) { event("progress", it.toString()) }
            "openExternal" -> runOnUiThread { external(a.getString(0)) }
            else -> throw Fatal("Not allowed.")
        }
        return null
    }
    companion object { const val HOST = "app.alexandarr.invalid" }
}
