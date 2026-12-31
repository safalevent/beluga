package sh.ratel.beluga.pdf

import android.content.Context
import android.graphics.Bitmap
import android.graphics.Color
import android.graphics.pdf.PdfRenderer
import android.net.Uri
import android.os.ParcelFileDescriptor
import expo.modules.kotlin.exception.CodedException
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.io.File
import java.io.IOException
import kotlin.math.sqrt

/**
 * A PDF's pages as pictures (BLG-1978), drawn by Android's own PdfRenderer: its WebView shows no
 * PDF. Only files in the app's cache, where a fetched document lands; the pictures go beside it, so
 * they are emptied with it. One page at a time, as PdfRenderer wants.
 */
class PdfPagesModule : Module() {
  private val context: Context
    get() = appContext.reactContext ?: throw IllegalStateException("No React context")

  override fun definition() = ModuleDefinition {
    Name("PdfPages")

    // Each page's height for a width of 1.
    AsyncFunction("open") { uri: String ->
      read(uri) { pdf, _ ->
        (0 until pdf.pageCount).map { i -> pdf.openPage(i).use { it.height.toDouble() / it.width.coerceAtLeast(1) } }
      }
    }

    AsyncFunction("draw") { uri: String, page: Int, width: Int ->
      read(uri) { pdf, file ->
        val out = File(file.parentFile, "${file.nameWithoutExtension}-p$page-$width.jpg")
        if (!out.exists()) pdf.openPage(page).use { draw(it, width, out) }
        Uri.fromFile(out).toString()
      }
    }
  }

  private fun draw(page: PdfRenderer.Page, width: Int, out: File) {
    val ratio = page.height.toDouble() / page.width.coerceAtLeast(1)
    // A very tall page is drawn smaller, never past MAX_PIXELS of memory.
    val w = minOf(width.toDouble(), sqrt(MAX_PIXELS / ratio)).toInt().coerceAtLeast(1)
    val bitmap = Bitmap.createBitmap(w, (w * ratio).toInt().coerceAtLeast(1), Bitmap.Config.ARGB_8888)
    try {
      // A page has no paper of its own: white, or it would be black in a JPEG.
      bitmap.eraseColor(Color.WHITE)
      page.render(bitmap, null, null, PdfRenderer.Page.RENDER_MODE_FOR_DISPLAY)
      // Whole or not there: a half-written picture never counts as drawn.
      val part = File(out.path + ".part")
      part.outputStream().use { bitmap.compress(Bitmap.CompressFormat.JPEG, 90, it) }
      if (!part.renameTo(out)) throw IOException("Couldn't keep the page")
    } finally {
      bitmap.recycle()
    }
  }

  private fun <T> read(uri: String, use: (PdfRenderer, File) -> T): T = synchronized(LOCK) {
    val file = File(Uri.parse(uri).path ?: "").canonicalFile
    if (!file.path.startsWith(context.cacheDir.canonicalPath + File.separator)) throw CodedException("ERR_PDF", "That file isn’t one the app fetched.", null)
    try {
      ParcelFileDescriptor.open(file, ParcelFileDescriptor.MODE_READ_ONLY).use { fd -> PdfRenderer(fd).use { use(it, file) } }
    } catch (e: SecurityException) {
      throw CodedException("ERR_PDF", "It needs a password, so the phone can’t show it.", e)
    } catch (e: IOException) {
      throw CodedException("ERR_PDF", "The phone couldn’t read this PDF.", e)
    }
  }

  private companion object {
    val LOCK = Any()
    const val MAX_PIXELS = 12_000_000.0
  }
}
