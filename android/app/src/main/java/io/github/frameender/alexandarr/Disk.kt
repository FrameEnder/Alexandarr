package io.github.frameender.alexandarr

import android.content.Context
import android.net.Uri
import android.provider.DocumentsContract
import android.provider.DocumentsContract.Document
import java.io.Closeable
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.io.RandomAccessFile
import java.nio.ByteBuffer
import java.nio.channels.FileChannel

data class Item(val path: String, val size: Long, val modified: Long, val ref: String)
/** A source is one address, or a hand-picked set: {"name", "items": [{"path", "from"}]}. */
fun Disk.open(source: String): Listing {
    if (!source.startsWith("{")) return scan(source)
    val o = org.json.JSONObject(source)
    val l = o.getJSONArray("items")
    return Listing(o.getString("name"), true, (0 until l.length()).map { i -> val x = l.getJSONObject(i); scan(x.getString("from")).files.single().copy(path = x.getString("path")) }, emptyList())
}

data class Listing(val name: String, val folder: Boolean, val files: List<Item>, val dirs: List<String>) { val size get() = files.sumOf { it.size } }

/** Where files are read from and written to. Android hands out document addresses, tests use plain files. */
interface Disk {
    fun scan(source: String): Listing
    fun read(ref: String): Handle
    fun write(ref: String): Handle
    /** Makes a new folder in `parent`, adding a number if the name is taken. Returns its address. */
    fun newFolder(parent: String, name: String): String
    fun child(folder: String, name: String, isFolder: Boolean): String
    fun children(folder: String): Map<String, String>
    fun size(ref: String): Long
    fun rename(ref: String, name: String): String
    fun delete(ref: String)
    fun label(ref: String): String
    class Handle(val channel: FileChannel, private val close: Closeable) : Closeable {
        fun read(at: Long, buf: ByteArray, off: Int, len: Int): Boolean { val b = ByteBuffer.wrap(buf, off, len); var p = at; while (b.hasRemaining()) { val n = channel.read(b, p); if (n <= 0) return false; p += n }; return true }
        fun write(at: Long, buf: ByteArray, len: Int) { val b = ByteBuffer.wrap(buf, 0, len); var p = at; while (b.hasRemaining()) p += channel.write(b, p) }
        override fun close() { channel.close(); close.close() }
    }
}

class SafDisk(private val c: Context) : Disk {
    private val r get() = c.contentResolver
    private fun isTree(u: Uri) = u.pathSegments.firstOrNull() == "tree"
    private fun root(u: Uri): Uri = if (isTree(u) && u.pathSegments.size == 2) DocumentsContract.buildDocumentUriUsingTree(u, DocumentsContract.getTreeDocumentId(u)) else u

    private data class Row(val uri: Uri, val name: String, val dir: Boolean, val size: Long, val modified: Long)
    private val cols = arrayOf(Document.COLUMN_DOCUMENT_ID, Document.COLUMN_DISPLAY_NAME, Document.COLUMN_MIME_TYPE, Document.COLUMN_SIZE, Document.COLUMN_LAST_MODIFIED)
    private fun rows(u: Uri, make: (String) -> Uri): List<Row> = r.query(u, cols, null, null, null)?.use { q ->
        val out = ArrayList<Row>()
        while (q.moveToNext()) out += Row(make(q.getString(0)), q.getString(1) ?: "file", q.getString(2) == Document.MIME_TYPE_DIR, if (q.isNull(3)) -1 else q.getLong(3), if (q.isNull(4)) 0 else q.getLong(4))
        out
    } ?: throw Fatal("That folder can't be read.")
    private fun list(folder: Uri) = rows(DocumentsContract.buildChildDocumentsUriUsingTree(folder, DocumentsContract.getDocumentId(folder))) { DocumentsContract.buildDocumentUriUsingTree(folder, it) }
    private fun one(u: Uri) = rows(u) { u }.firstOrNull() ?: throw java.io.FileNotFoundException(u.toString())

    override fun scan(source: String): Listing {
        val u = root(Uri.parse(source))
        val top = one(u)
        if (!top.dir) {
            if (top.size < 0) throw Fatal("That app doesn't say how large the file is. Save the file to the phone first.")
            return Listing(top.name, false, listOf(Item(top.name, top.size, top.modified, u.toString())), emptyList())
        }
        val files = ArrayList<Item>()
        val dirs = ArrayList<String>()
        fun walk(d: Uri, rel: String) {
            val l = list(d).sortedBy { it.name }
            if (l.isEmpty() && rel.isNotEmpty()) dirs += rel
            for (x in l) { val p = if (rel.isEmpty()) x.name else "$rel/${x.name}"; if (x.dir) walk(x.uri, p) else files += Item(p, x.size.coerceAtLeast(0), x.modified, x.uri.toString()) }
        }
        walk(u, "")
        if (files.isEmpty()) throw Fatal("That folder has no files.")
        return Listing(top.name, true, files, dirs)
    }
    private fun open(ref: String, mode: String): Disk.Handle {
        val fd = r.openFileDescriptor(Uri.parse(ref), mode) ?: throw java.io.FileNotFoundException(ref)
        val ch = if (mode == "r") FileInputStream(fd.fileDescriptor).channel else FileOutputStream(fd.fileDescriptor).channel
        return Disk.Handle(ch, fd)
    }
    override fun read(ref: String) = open(ref, "r")
    override fun write(ref: String) = open(ref, "rw")
    override fun newFolder(parent: String, name: String): String {
        val p = root(Uri.parse(parent))
        val have = list(p).map { it.name.lowercase() }.toSet()
        var n = name
        var i = 2
        while (n.lowercase() in have || n.removeSuffix(PART).lowercase() in have) n = name.removeSuffix(PART) + " (${i++})" + if (name.endsWith(PART)) PART else ""
        return child(p.toString(), n, true)
    }
    override fun child(folder: String, name: String, isFolder: Boolean): String =
        DocumentsContract.createDocument(r, Uri.parse(folder), if (isFolder) Document.MIME_TYPE_DIR else "application/octet-stream", name)?.toString() ?: throw Fatal("The chosen folder doesn't allow new files.")
    override fun children(folder: String) = list(Uri.parse(folder)).associate { it.name to it.uri.toString() }
    override fun size(ref: String) = one(Uri.parse(ref)).size
    override fun rename(ref: String, name: String) = DocumentsContract.renameDocument(r, Uri.parse(ref), name)?.toString() ?: ref
    override fun delete(ref: String) { DocumentsContract.deleteDocument(r, Uri.parse(ref)) }
    override fun label(ref: String): String = runCatching { DocumentsContract.getDocumentId(root(Uri.parse(ref))).substringAfter(':').ifEmpty { "Storage" } }.getOrDefault(ref)

    companion object { const val PART = ".alxpart" }
}

class FileDisk : Disk {
    override fun scan(source: String): Listing {
        val s = File(source)
        if (s.isFile) return Listing(s.name, false, listOf(Item(s.name, s.length(), s.lastModified(), s.path)), emptyList())
        val all = s.walkTopDown().toList()
        return Listing(s.name, true, all.filter { it.isFile }.map { Item(it.relativeTo(s).invariantSeparatorsPath, it.length(), it.lastModified(), it.path) }.sortedBy { it.path }, all.filter { it != s && it.isDirectory && it.list()!!.isEmpty() }.map { it.relativeTo(s).invariantSeparatorsPath })
    }
    override fun read(ref: String) = RandomAccessFile(ref, "r").let { Disk.Handle(it.channel, it) }
    override fun write(ref: String) = RandomAccessFile(ref, "rw").let { Disk.Handle(it.channel, it) }
    override fun newFolder(parent: String, name: String) = File(parent, name).also { it.mkdirs() }.path
    override fun child(folder: String, name: String, isFolder: Boolean) = File(folder, name).also { if (isFolder) it.mkdir() else it.createNewFile() }.path
    override fun children(folder: String) = File(folder).listFiles()!!.associate { it.name to it.path }
    override fun size(ref: String) = File(ref).length()
    override fun rename(ref: String, name: String) = File(File(ref).parentFile, name).also { File(ref).renameTo(it) }.path
    override fun delete(ref: String) { File(ref).deleteRecursively() }
    override fun label(ref: String) = ref
}
