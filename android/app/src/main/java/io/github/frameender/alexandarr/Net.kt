package io.github.frameender.alexandarr

import okhttp3.ConnectionPool
import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import org.json.JSONObject
import java.io.IOException
import java.net.Inet4Address
import java.net.InetAddress
import java.security.MessageDigest
import java.security.cert.CertificateException
import java.security.cert.X509Certificate
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.TimeUnit
import javax.net.ssl.SSLContext
import javax.net.ssl.SSLException
import javax.net.ssl.X509TrustManager

data class Server(val url: String, val fingerprint: String, val key: String)

/** An answer from the server that isn't a success. */
class ApiError(val status: Int, message: String) : IOException(message)
/** Something that trying again won't fix. */
class Fatal(message: String) : IOException(message)

object Net {
    private const val CHANGED = "The server's certificate has changed. If you didn't replace it, someone may be intercepting the connection. To accept a new certificate, disconnect and add the server again."
    private val JSON = "application/json".toMediaType()
    private val BIN = "application/octet-stream".toMediaType()
    /** Where pictures from the server are kept, so covers show at once the next time. Set before first use. */
    @Volatile var cacheDir: java.io.File? = null
    private val base by lazy {
        OkHttpClient.Builder().connectTimeout(10, TimeUnit.SECONDS).readTimeout(90, TimeUnit.SECONDS).writeTimeout(90, TimeUnit.SECONDS)
            .apply { cacheDir?.let { cache(okhttp3.Cache(java.io.File(it, "http"), 256L shl 20)) } }.build()
    }
    private val clients = ConcurrentHashMap<String, OkHttpClient>()

    fun fingerprint(c: X509Certificate) = MessageDigest.getInstance("SHA-256").digest(c.encoded).joinToString(":") { "%02X".format(it) }

    /** Trusts exactly one certificate: the one the person confirmed. With no pin it only records what it saw. */
    private class Pin(val want: String?, val saw: (String) -> Unit = {}) : X509TrustManager {
        override fun checkClientTrusted(c: Array<X509Certificate>, t: String) = throw CertificateException()
        override fun checkServerTrusted(c: Array<X509Certificate>, t: String) {
            val f = fingerprint(c[0])
            saw(f)
            if (want == null) throw CertificateException("looking only")
            if (f != want) throw CertificateException(CHANGED)
        }
        override fun getAcceptedIssuers(): Array<X509Certificate> = arrayOf()
    }

    private fun pinned(p: Pin): OkHttpClient {
        val ssl = SSLContext.getInstance("TLS").apply { init(null, arrayOf(p), null) }
        // The exact certificate is checked, so the name in it adds nothing.
        return base.newBuilder().connectionPool(ConnectionPool(16, 2, TimeUnit.MINUTES)).sslSocketFactory(ssl.socketFactory, p).hostnameVerifier { _, _ -> true }
            // Separate connections carry more than one shared HTTP/2 connection here.
            .protocols(listOf(okhttp3.Protocol.HTTP_1_1)).build().also { it.dispatcher.maxRequestsPerHost = 16 }
    }

    fun client(s: Server): OkHttpClient = if (s.fingerprint.isEmpty()) base else clients.getOrPut(s.fingerprint) { pinned(Pin(s.fingerprint)) }
    val plain get() = base

    fun request(s: Server, method: String, path: String, body: RequestBody? = null): Request {
        val root = s.url.toHttpUrlOrNull() ?: throw Fatal("That address isn't valid.")
        val u = root.resolve(path)?.takeIf { it.host == root.host && it.port == root.port && it.scheme == root.scheme } ?: throw Fatal("Wrong server address.")
        val b = Request.Builder().url(u)
        if (s.key.isNotEmpty()) b.header("Authorization", "Bearer ${s.key}")
        return b.method(method, body ?: if (method == "POST" || method == "PUT" || method == "PATCH") ByteArray(0).toRequestBody(null) else null).build()
    }

    fun send(s: Server, r: Request, seconds: Long = 90): Response = client(s).newBuilder().readTimeout(seconds, TimeUnit.SECONDS).build().newCall(r).execute()

    fun check(r: Response): Response {
        if (r.isSuccessful) return r
        val t = r.use { it.body?.string().orEmpty() }
        throw ApiError(r.code, runCatching { JSONObject(t).getJSONObject("error").getString("message") }.getOrDefault("The server answered ${r.code}."))
    }

    fun json(s: Server, method: String, path: String, body: JSONObject? = null, seconds: Long = 90): JSONObject =
        check(send(s, request(s, method, "/api/v1$path", body?.toString()?.toRequestBody(JSON)), seconds)).use { JSONObject(it.body!!.string()) }

    fun bytes(b: ByteArray, json: Boolean) = b.toRequestBody(if (json) JSON else BIN)

    private fun ask(s: Server): JSONObject {
        val j = runCatching { json(s, "GET", "/server", null, 10) }.getOrElse { if (it is ApiError || it is org.json.JSONException) throw Fatal("Something answered there, but it isn't an Alexandarr server.") else throw it }
        if (j.optString("app") != "alexandarr") throw Fatal("Something answered there, but it isn't an Alexandarr server.")
        return j
    }

    fun origin(text: String): HttpUrl? = text.trim().trimEnd('/').toHttpUrlOrNull()?.newBuilder()?.encodedPath("/")?.query(null)?.fragment(null)?.build()

    /** Looks at an address: is it Alexandarr, and what certificate does it show? */
    fun probe(input: String): JSONObject {
        val t = input.trim()
        if (t.isEmpty()) throw Fatal("Enter the server address.")
        val tries = if (t.startsWith("http://", true) || t.startsWith("https://", true)) listOf(t) else listOf("https://$t", "http://$t")
        var answered: Fatal? = null
        for (a in tries) {
            val o = origin(a) ?: throw Fatal("That address isn't valid.")
            val url = o.toString().trimEnd('/')
            try {
                var fp = ""
                val info = try { ask(Server(url, "", "")) } catch (e: SSLException) {
                    if (o.scheme != "https") throw e
                    runCatching { pinned(Pin(null) { fp = it }).newCall(Request.Builder().url(o).build()).execute().close() }
                    if (fp.isEmpty()) throw e
                    ask(Server(url, fp, ""))
                }
                return JSONObject().put("url", url).put("name", info.optString("name")).put("version", info.optString("version")).put("fingerprint", fp)
                    .put("trusted", o.scheme == "https" && fp.isEmpty()).put("setup_required", info.optBoolean("setup_required"))
            } catch (e: Fatal) { answered = e } catch (_: IOException) { }
        }
        throw answered ?: Fatal("Couldn't reach a server at that address. Check the address, the port and your network.")
    }

    fun isPrivate(host: String): Boolean {
        if (host == "localhost" || Regex("\\.(local|lan|home\\.arpa|internal|ts\\.net)$").containsMatchIn(host)) return true
        if (!Regex("\\d+(\\.\\d+){3}").matches(host)) return false
        val a = InetAddress.getByName(host) as? Inet4Address ?: return false
        val b = a.address
        return a.isSiteLocalAddress || a.isLoopbackAddress || (b[0].toInt() == 100 && (b[1].toInt() and 0xC0) == 64)
    }

    /** True when the server didn't answer at all, as opposed to answering with a problem. */
    fun unreachable(e: Throwable) = e is java.net.ConnectException || e is java.net.SocketTimeoutException || e is java.net.UnknownHostException || e is java.net.NoRouteToHostException ||
        (e is java.net.SocketException && e !is javax.net.ssl.SSLException) || (e is IOException && e.message.orEmpty().startsWith("unexpected end of stream"))

    fun explain(e: Throwable): String {
        var c: Throwable? = e
        while (c != null) { if (c is CertificateException && c.message == CHANGED) return CHANGED; c = c.cause }
        val m = e.message.orEmpty()
        return when {
            e is ApiError || e is Fatal -> m
            m.contains("ENOSPC") || m.contains("No space left") -> "This device is full. Make room, then press Resume."
            e is SecurityException || m.contains("EACCES") -> "The app may no longer use that folder. Choose it again."
            e is java.io.FileNotFoundException -> "A file is no longer there."
            e is IOException -> "The server can't be reached. Press Resume when it's back."
            else -> m.ifEmpty { e.javaClass.simpleName }
        }
    }
}
