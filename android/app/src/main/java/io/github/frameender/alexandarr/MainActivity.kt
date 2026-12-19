package io.github.frameender.alexandarr

import android.Manifest
import android.annotation.SuppressLint
import android.app.Activity
import android.app.Presentation
import android.content.Context
import android.hardware.display.DisplayManager
import android.view.Display
import android.view.InputDevice
import android.view.KeyEvent
import android.view.MotionEvent
import android.content.Intent
import android.graphics.Color
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.util.Base64
import android.view.ViewGroup
import android.view.View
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
        web = makeWeb(this)
        val root = FrameLayout(this).apply { setBackgroundColor(Color.parseColor("#0C111D")); addView(web, ViewGroup.LayoutParams(-1, -1)) }
        root.setOnApplyWindowInsetsListener { v, i ->
            // The page draws to the top edge; its header leaves room for a camera cutout or status bar
            // itself, so the space doesn't show as an empty band.
            val top: Int
            if (Build.VERSION.SDK_INT >= 30) { val b = i.getInsets(WindowInsets.Type.systemBars() or WindowInsets.Type.displayCutout() or WindowInsets.Type.ime()); top = b.top; v.setPadding(b.left, 0, b.right, b.bottom) }
            else @Suppress("DEPRECATION") { top = i.systemWindowInsetTop; v.setPadding(i.systemWindowInsetLeft, 0, i.systemWindowInsetRight, i.systemWindowInsetBottom) }
            insetTop = (top / resources.displayMetrics.density).toInt()
            js(web, "document.documentElement.style.setProperty('--inset-top','${insetTop}px')")
            if (Build.VERSION.SDK_INT >= 30) WindowInsets.CONSUMED else @Suppress("DEPRECATION") i.consumeSystemWindowInsets()
        }
        setContentView(root)
        if (Build.VERSION.SDK_INT >= 28) window.attributes = window.attributes.apply { layoutInDisplayCutoutMode = android.view.WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES }
        immersive(window)
        app.listener = { event("transfers", app.transfers.list(app.config.current).toString()) }
        displays.registerDisplayListener(watch, null)
        applyDual(reload = false)
        web.loadUrl("https://$HOST/")
        app.transfers.next()
    }
    // Games deleted or moved by hand drop off the list: checked when the app comes to the front and every few minutes.
    private var rechecks: java.util.concurrent.ScheduledExecutorService? = null
    override fun onStart() {
        super.onStart(); second?.show()
        rechecks = java.util.concurrent.Executors.newSingleThreadScheduledExecutor().also { it.scheduleWithFixedDelay({ runCatching { app.transfers.recheck() } }, 2, 180, java.util.concurrent.TimeUnit.SECONDS) }
    }
    override fun onWindowFocusChanged(has: Boolean) { super.onWindowFocusChanged(has); if (has) immersive(window) }

    /** Full screen: the bars hide, and a swipe from the edge brings them back for a moment. */
    private fun immersive(w: android.view.Window) {
        val on = app.config.fullScreen
        if (Build.VERSION.SDK_INT >= 30) {
            val c = w.insetsController ?: return
            if (on) { c.systemBarsBehavior = android.view.WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE; c.hide(WindowInsets.Type.systemBars()) } else c.show(WindowInsets.Type.systemBars())
        } else @Suppress("DEPRECATION") {
            w.decorView.systemUiVisibility = if (on) View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY or View.SYSTEM_UI_FLAG_FULLSCREEN or View.SYSTEM_UI_FLAG_HIDE_NAVIGATION or View.SYSTEM_UI_FLAG_LAYOUT_STABLE else 0
        }
    }
    override fun onStop() { rechecks?.shutdownNow(); rechecks = null; second?.hide(); super.onStop() }
    override fun onDestroy() { displays.unregisterDisplayListener(watch); second?.dismiss(); app.listener = null; web.destroy(); secondWeb?.destroy(); pool.shutdown(); super.onDestroy() }
    @Deprecated("Deprecated in Java") override fun onBackPressed() {
        if (second != null) { pad("b", true); pad("b", false); return }
        if (web.canGoBack()) web.goBack() else moveTaskToBack(true)
    }

    @SuppressLint("SetJavaScriptEnabled", "JavascriptInterface")
    private fun makeWeb(c: Context): WebView = WebView(c).apply {
        setBackgroundColor(Color.parseColor("#131A2A"))
        settings.javaScriptEnabled = true
        settings.domStorageEnabled = true
        settings.allowFileAccess = false
        settings.allowContentAccess = false
        settings.textZoom = 100
        // Trailers start when chosen, and play silently on the upper screen.
        settings.mediaPlaybackRequiresUserGesture = false
        webViewClient = Client()
        webChromeClient = WebChromeClient()
        addJavascriptInterface(Bridge(this), "AlexNative")
    }

    private fun views() = listOfNotNull(web, secondWeb)
    private fun js(v: WebView, s: String) = runOnUiThread { if (!isDestroyed) v.evaluateJavascript(s, null) }
    @Volatile private var insetTop = 0

    private fun event(ch: String, json: String) = views().forEach { js(it, "window.__alxEvent&&__alxEvent('$ch',$json)") }

    // ---- Two screens ----
    private val displays by lazy { getSystemService(DisplayManager::class.java) }
    private var second: Presentation? = null
    private var secondWeb: WebView? = null
    private val watch = object : DisplayManager.DisplayListener {
        override fun onDisplayAdded(id: Int) = applyDual()
        override fun onDisplayRemoved(id: Int) = applyDual()
        override fun onDisplayChanged(id: Int) {}
    }
    /** Any screen besides this one: the AYN Thor shows its lower screen as a second display. */
    @Suppress("DEPRECATION")
    private fun otherDisplay(): Display? = displays.displays.firstOrNull { it.displayId != windowManager.defaultDisplay.displayId && it.state != Display.STATE_OFF && it.isValid }
    private fun role(v: WebView): String = when {
        second == null -> "single"
        (v === web) != app.config.swapScreens -> "top"
        else -> "bottom"
    }
    /** Controller buttons go to the screen with the store on it. */
    private fun padTarget(): WebView = views().firstOrNull { role(it) == "bottom" } ?: web

    /** Puts the store on the second screen, or takes it off. Pages reload only when the layout really changes. */
    private fun applyDual(reload: Boolean = true, force: Boolean = false) {
        val d = if (app.config.dual) otherDisplay() else null
        if (d == null && second == null) return
        if (d != null && second?.display?.displayId == d.displayId) { if (force) { web.reload(); secondWeb?.reload() }; return }
        second?.dismiss(); secondWeb?.destroy(); second = null; secondWeb = null
        if (d != null) {
            val p = object : Presentation(this, d) {
                override fun dispatchKeyEvent(e: KeyEvent) = padKey(e) || super.dispatchKeyEvent(e)
                override fun dispatchGenericMotionEvent(e: MotionEvent) = padMotion(e) || super.dispatchGenericMotionEvent(e)
            }
            val v = makeWeb(p.context)
            p.setContentView(v)
            if (runCatching { p.show() }.isFailure) { v.destroy(); if (reload) web.reload(); return }
            p.window?.let { immersive(it) }
            second = p; secondWeb = v
            v.loadUrl("https://$HOST/")
        }
        if (reload) web.reload()
    }

    // ---- Controllers: sent to the page as buttons, so every screen works the same way ----
    private fun isPad(e: android.view.InputEvent) = e.source.let { it and InputDevice.SOURCE_GAMEPAD == InputDevice.SOURCE_GAMEPAD || it and InputDevice.SOURCE_JOYSTICK == InputDevice.SOURCE_JOYSTICK || it and InputDevice.SOURCE_DPAD == InputDevice.SOURCE_DPAD }
    private fun pad(b: String, down: Boolean) = js(padTarget(), "window.__alxPad&&__alxPad('$b',$down)")
    fun padKey(e: KeyEvent): Boolean {
        // Built-in controls on some handhelds report as a keyboard. Gamepad buttons are always ours,
        // and with two screens the D-pad and Menu are too.
        val button = e.keyCode in KeyEvent.KEYCODE_BUTTON_A..KeyEvent.KEYCODE_BUTTON_MODE
        if (!isPad(e) && !button && second == null) return false
        val b = when (e.keyCode) {
            KeyEvent.KEYCODE_BUTTON_A, KeyEvent.KEYCODE_DPAD_CENTER -> "a"; KeyEvent.KEYCODE_BUTTON_B -> "b"; KeyEvent.KEYCODE_BUTTON_X -> "x"; KeyEvent.KEYCODE_BUTTON_Y -> "y"
            KeyEvent.KEYCODE_BUTTON_L1 -> "lb"; KeyEvent.KEYCODE_BUTTON_R1 -> "rb"; KeyEvent.KEYCODE_BUTTON_L2 -> "lt"; KeyEvent.KEYCODE_BUTTON_R2 -> "rt"
            KeyEvent.KEYCODE_BUTTON_START, KeyEvent.KEYCODE_MENU -> "start"; KeyEvent.KEYCODE_BUTTON_SELECT -> "select"
            KeyEvent.KEYCODE_DPAD_UP -> "up"; KeyEvent.KEYCODE_DPAD_DOWN -> "down"; KeyEvent.KEYCODE_DPAD_LEFT -> "left"; KeyEvent.KEYCODE_DPAD_RIGHT -> "right"
            else -> return false
        }
        // The page repeats held directions itself.
        if (e.repeatCount == 0 && (e.action == KeyEvent.ACTION_DOWN || e.action == KeyEvent.ACTION_UP)) pad(b, e.action == KeyEvent.ACTION_DOWN)
        return true
    }
    private val stickHeld = HashSet<String>()
    private var lastStick = 0f
    fun padMotion(e: MotionEvent): Boolean {
        if (e.source and InputDevice.SOURCE_JOYSTICK != InputDevice.SOURCE_JOYSTICK || e.action != MotionEvent.ACTION_MOVE) return false
        val x = e.getAxisValue(MotionEvent.AXIS_X).let { if (kotlin.math.abs(it) > 0.5f) it else e.getAxisValue(MotionEvent.AXIS_HAT_X) }
        val y = e.getAxisValue(MotionEvent.AXIS_Y).let { if (kotlin.math.abs(it) > 0.5f) it else e.getAxisValue(MotionEvent.AXIS_HAT_Y) }
        val lt = maxOf(e.getAxisValue(MotionEvent.AXIS_LTRIGGER), e.getAxisValue(MotionEvent.AXIS_BRAKE))
        val rt = maxOf(e.getAxisValue(MotionEvent.AXIS_RTRIGGER), e.getAxisValue(MotionEvent.AXIS_GAS))
        val now = buildSet { if (x < -0.5f) add("left"); if (x > 0.5f) add("right"); if (y < -0.5f) add("up"); if (y > 0.5f) add("down"); if (lt > 0.6f) add("lt"); if (rt > 0.6f) add("rt") }
        for (b in stickHeld - now) pad(b, false)
        for (b in now - stickHeld) pad(b, true)
        stickHeld.clear(); stickHeld.addAll(now)
        val ry = e.getAxisValue(MotionEvent.AXIS_RZ)
        if (kotlin.math.abs(ry - lastStick) > 0.05f || (ry == 0f && lastStick != 0f)) { lastStick = ry; js(padTarget(), "window.__alxStick&&__alxStick(0,$ry)") }
        return true
    }
    override fun dispatchKeyEvent(e: KeyEvent) = padKey(e) || super.dispatchKeyEvent(e)
    override fun dispatchGenericMotionEvent(e: MotionEvent) = padMotion(e) || super.dispatchGenericMotionEvent(e)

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
                answer(200, type, b, mapOf("Content-Security-Policy" to "default-src 'self'; img-src 'self' data: blob:; media-src 'self' blob:; style-src 'self' 'unsafe-inline'; object-src 'none'; base-uri 'none'; frame-src 'none'"))
            } catch (_: java.io.IOException) { answer(404, "text/plain", ByteArray(0)) }
        }
    }

    private inner class Bridge(private val view: WebView) {
        @JavascriptInterface fun version(): String = BuildConfig.VERSION_NAME
        @JavascriptInterface fun screen(): String = role(view)
        @JavascriptInterface fun insetTop(): Int = if (view === web) insetTop else 0
        /** A message for the page on the other screen. */
        @JavascriptInterface fun dual(msg: String) {
            val m = runCatching { JSONObject(msg) }.getOrNull() ?: return
            views().filter { it !== view }.forEach { js(it, "window.__alxEvent&&__alxEvent('dual',$m)") }
        }
        @JavascriptInterface fun call(id: Int, fn: String, args: String) {
            pool.execute {
                val (ok, v) = try { true to (run(fn, JSONArray(args)) ?: "null") } catch (e: Throwable) { false to JSONObject.quote(Net.explain(e)) }
                js(view, "__alx($id,$ok,$v)")
            }
        }
    }

    private val saves by lazy { Saves(app.disk) }
    @Volatile private var scanning: Scan? = null
    /** A scanned path (a chosen folder, a slash, and the path inside) back to the file or folder it names. */
    private fun resolveFound(path: String): String {
        val root = contentResolver.persistedUriPermissions.map { it.uri.toString() }.filter { path == it || path.startsWith("$it/") }.maxByOrNull { it.length } ?: throw Fatal("Choose that folder again.")
        var cur = app.disk.ensure(root, "")
        for (p in path.removePrefix(root).split('/').filter { it.isNotEmpty() }) cur = app.disk.children(cur).entries.firstOrNull { it.key.equals(p, true) }?.value ?: throw Fatal("$path isn't there any more.")
        return cur
    }
    /** Save folders are only ones this app was given, with write access. */
    /** Folders this app was given with write access, or folders inside one (the download folder's, say). */
    private fun owned(root: String): String {
        if (contentResolver.persistedUriPermissions.none { it.isWritePermission && (it.uri.toString() == root || root.startsWith(it.uri.toString() + "/document/")) }) throw Fatal("Choose that folder again.")
        return root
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

    private fun settingsJson() = app.config.run { JSONObject().put("downloadDir", if (downloadDir.isEmpty()) "" else app.disk.label(downloadDir)).put("connections", connections).put("updateRepo", updateRepo).put("autoCheck", autoCheck).put("dual", dual).put("swapScreens", swapScreens).put("fullScreen", fullScreen).put("secondScreen", otherDisplay() != null).put("folders", folders.takeIf { it.isNotEmpty() }?.let { JSONObject(it) } ?: JSONObject.NULL).put("saves", saves.takeIf { it.isNotEmpty() }?.let { JSONObject(it) } ?: JSONObject.NULL).put("deviceName", "${Build.MANUFACTURER} ${Build.MODEL}").toString() }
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
                if (o.optString("dir").isBlank() && contentResolver.persistedUriPermissions.none { it.uri.toString() == c.downloadDir && it.isWritePermission } && !chooseDownloadDir()) throw Fatal("Choose a folder for downloads first.")
                askToNotify()
                val target = o.optString("dir").takeIf { it.isNotBlank() }?.let { owned(it) }
                    ?: o.optString("folder").takeIf { it.isNotBlank() }?.let { app.disk.ensure(c.downloadDir, it) } ?: c.downloadDir
                return JSONObject.quote(app.transfers.download(c.current!!, o.getLong("version_id"), o.getLong("game_id"), o.getString("title"), target, o.optBoolean("flat")))
            }
            "transfers" -> return app.transfers.list(c.current).toString()
            "transferAction" -> {
                if (a.getString(1) == "open") throw Fatal("It is in ${app.disk.label(c.downloadDir)}.")
                if (a.getString(1) == "delete") { app.transfers.deleteFiles(a.getString(0)); return null }
                val ids = a.optJSONArray(0)
                app.transfers.act(if (ids == null) listOf(a.getString(0)) else (0 until ids.length()).map { ids.getString(it) }, a.getString(1))
            }
            "settings" -> return settingsJson()
            "setSettings" -> {
                val o = a.getJSONObject(0)
                if (o.has("connections")) c.connections = o.getInt("connections"); if (o.has("updateRepo")) { c.updateRepo = Updater.parse(o.getString("updateRepo")).url; release = null }; if (o.has("autoCheck")) c.autoCheck = o.getBoolean("autoCheck")
                if (o.has("folders")) c.folders = o.optJSONObject("folders")?.toString() ?: ""
                if (o.has("saves")) c.saves = o.optJSONObject("saves")?.toString() ?: ""
                if (o.has("fullScreen")) { c.fullScreen = o.getBoolean("fullScreen"); runOnUiThread { immersive(window); second?.window?.let { immersive(it) } } }
                if (o.has("dual") || o.has("swapScreens")) { if (o.has("dual")) c.dual = o.getBoolean("dual"); if (o.has("swapScreens")) c.swapScreens = o.getBoolean("swapScreens"); runOnUiThread { applyDual(force = o.has("swapScreens")) } }
                return settingsJson()
            }
            "pickDownloadDir" -> { chooseDownloadDir(); return settingsJson() }
            "checkUpdate" -> { val r = check(); return JSONObject().put("current", BuildConfig.VERSION_NAME).put("latest", r.version).put("available", Updater.newer(r.version, BuildConfig.VERSION_NAME)).put("notes", r.notes).put("page", r.page).toString() }
            "installUpdate" -> Updater.install(this, release ?: check()) { event("progress", it.toString()) }
            "openExternal" -> runOnUiThread { external(a.getString(0)) }
            "scanFiles" -> {
                val o = a.getJSONObject(0)
                if (o.optString("roots") == "computer") throw Fatal("Android apps can only look in folders you choose. Choose your ROM folders instead.")
                val roots = o.getJSONArray("roots").let { r -> (0 until r.length()).map { owned(r.getString(it)) } }
                val sizes = o.getJSONArray("sizes").let { r -> (0 until r.length()).associate { i -> r.getJSONArray(i).let { p -> p.getLong(0) to p.getJSONArray(1).let { h -> (0 until h.length()).map { h.getString(it) }.toSet() } } } }
                val inner = o.getJSONArray("inner").let { r -> (0 until r.length()).map { r.getLong(it) }.toSet() }
                scanning?.stop = true
                val sc = Scan(app.disk).also { scanning = it }
                try { return sc.run(roots, o.getLong("chunk"), sizes, inner) { event("scan", it.toString()) }.toString() } finally { if (scanning === sc) scanning = null }
            }
            "cancelScan" -> scanning?.stop = true
            "listFolders" -> { if (c.downloadDir.isEmpty()) return "[]"; return Scan(app.disk).folders(app.disk.ensure(c.downloadDir, "")).toString() }
            "recheckLocal" -> return app.transfers.recheck().toString()
            "linkLocal" -> {
                val l = a.getJSONArray(0)
                val list = (0 until l.length()).map { l.getJSONObject(it) }.map { o ->
                    o.put("ref", resolveFound(o.getString("path")))
                    o.optJSONArray("files")?.let { f -> o.put("refs", JSONArray((0 until f.length()).map { resolveFound(f.getString(it)) })) }
                    o
                }
                return JSONArray(app.transfers.link(c.current!!, list)).toString()
            }
            "pickFolder", "pickSaveFolder" -> {
                val u = choose(Intent(Intent.ACTION_OPEN_DOCUMENT_TREE).addFlags(Intent.FLAG_GRANT_WRITE_URI_PERMISSION)) ?: return "null"
                return JSONObject().put("root", u.toString()).put("label", app.disk.label(u.toString())).toString()
            }
            "saveFolderHints" -> return "[]"
            "saveList" -> { val l = a.getJSONArray(0); for (i in 0 until l.length()) owned(l.getJSONObject(i).getString("root")); return saves.list(l).toString() }
            "saveRead" -> return JSONObject.quote(saves.read(owned(a.getString(0)), a.getString(1)))
            "saveWrite" -> saves.write(owned(a.getString(0)), a.getString(1), a.getString(2))
            else -> throw Fatal("Not allowed.")
        }
        return null
    }
    companion object { const val HOST = "app.alexandarr.invalid" }
}
