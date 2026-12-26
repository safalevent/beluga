package sh.ratel.beluga.widgets

import android.content.Context
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Matrix
import android.graphics.Paint
import android.graphics.Path
import android.graphics.RectF
import androidx.core.graphics.PathParser
import org.json.JSONArray
import org.json.JSONObject

/** A shape as the app worked it out (lib/widget-art.ts): a path, its fill and line, where it goes, and whether it stays inside the body. */
class Shape(val path: Path, val at: Matrix, val fill: Int?, val line: Int?, val width: Float, val alpha: Int, val inside: Boolean)

/** One look of a whale, in light or in dark: its water's colours, and itself. */
class Look(val water: Int, val behind: Int, val line: Int, val bar: Int, val newest: Int, val box: FloatArray, val body: Path, val shapes: List<Shape>)

/** A widget's water in one size: three paths and where the whale is; or bars and the floor under them. */
class Scene(val w: Float, val h: Float, val behind: Path?, val water: Path?, val line: Path?, val whale: FloatArray?, val bars: List<FloatArray>, val floor: Float)

/**
 * Paints a widget's picture (docs/sentinel-bots.md, How a widget looks). Everything in it is worked
 * out by the app with the board's own drawing code; here it is only filled and stroked, so a widget
 * on the Home screen can't look any different from the one on the board.
 */
object SeaPaint {
  /** The picture, its corners cut like the card's. Not sharper than needed: a widget may only carry so many pixels. */
  fun picture(c: Context, scene: Scene, look: Look, wDp: Float, hDp: Float): Bitmap {
    val s = c.resources.displayMetrics.density.coerceAtMost(2f)
    val w = (wDp * s).toInt().coerceIn(40, 900)
    val h = (hDp * s).toInt().coerceIn(40, 900)
    val bmp = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888)
    val cv = Canvas(bmp)
    val r = c.resources.getDimension(R.dimen.beluga_widget_radius) / c.resources.displayMetrics.density * s
    cv.clipPath(Path().apply { addRoundRect(RectF(0f, 0f, w.toFloat(), h.toFloat()), r, r, Path.Direction.CW) })
    // The launcher's size is not quite the one it was drawn for: as wide as it is, and standing on the same ground.
    val k = w / scene.w
    cv.translate(0f, h - scene.h * k)
    cv.scale(k, k)
    if (scene.bars.isNotEmpty()) bars(cv, scene, look) else sea(cv, scene, look)
    return bmp
  }

  private fun sea(cv: Canvas, scene: Scene, look: Look) {
    scene.behind?.let { cv.drawPath(it, filled(look.behind)) }
    scene.whale?.let { whale(cv, look, it[0], it[1], it[2], it[3]) }
    scene.water?.let { cv.drawPath(it, filled(look.water)) }
    scene.line?.let { cv.drawPath(it, stroked(look.line, 1.75f)) }
  }

  private fun bars(cv: Canvas, scene: Scene, look: Look) {
    scene.bars.forEachIndexed { i, b ->
      val r = minOf(5f, b[2] / 2.4f)
      cv.drawRoundRect(RectF(b[0], b[1], b[0] + b[2], b[1] + b[3] + 12f), r, r, filled(if (i == scene.bars.size - 1) look.newest else look.bar))
    }
    cv.drawRect(0f, scene.h - scene.floor, scene.w, scene.h, filled(look.behind))
  }

  /** Itself, `size` wide, its bottom at `bottom`, leaning as the water does. */
  fun whale(cv: Canvas, look: Look, x: Float, bottom: Float, size: Float, tilt: Float) {
    val (left, top, bw, bh) = look.box
    val k = size / bw
    cv.save()
    cv.translate(x, bottom - bh * k)
    cv.rotate(tilt, size / 2, bh * k * 0.8f)
    cv.scale(k, k)
    cv.translate(-left, -top)
    for (s in look.shapes) {
      cv.save()
      if (s.inside) cv.clipPath(look.body)
      cv.concat(s.at)
      s.fill?.let { cv.drawPath(s.path, filled(it).apply { alpha = alpha * s.alpha / 255 }) }
      s.line?.let { cv.drawPath(s.path, stroked(it, s.width).apply { alpha = alpha * s.alpha / 255 }) }
      cv.restore()
    }
    cv.restore()
  }

  private fun filled(color: Int) = Paint(Paint.ANTI_ALIAS_FLAG).apply { this.color = color }
  private fun stroked(color: Int, width: Float) = Paint(Paint.ANTI_ALIAS_FLAG).apply {
    this.color = color
    style = Paint.Style.STROKE
    strokeWidth = width
    strokeCap = Paint.Cap.ROUND
    strokeJoin = Paint.Join.ROUND
  }

  // ---- reading what the app worked out (nothing of it is trusted to be there)

  private fun path(d: String?): Path? = try { if (d.isNullOrEmpty()) null else PathParser.createPathFromPathData(d) } catch (_: RuntimeException) { null }

  private fun floats(a: JSONArray?): FloatArray? = a?.let { FloatArray(it.length()) { i -> it.optDouble(i, 0.0).toFloat() } }

  /** An affine a b c d e f, as SVG has it. */
  private fun matrix(a: JSONArray?): Matrix {
    val m = floats(a)?.takeIf { it.size == 6 } ?: return Matrix()
    return Matrix().apply { setValues(floatArrayOf(m[0], m[2], m[4], m[1], m[3], m[5], 0f, 0f, 1f)) }
  }

  private fun color(o: JSONObject, key: String): Int? = TileRender.parseTint(o.optString(key))

  fun scene(o: JSONObject?): Scene? {
    if (o == null) return null
    val w = o.optDouble("w", 0.0).toFloat()
    val h = o.optDouble("h", 0.0).toFloat()
    if (w <= 0 || h <= 0) return null
    val bars = o.optJSONArray("bars")?.let { a -> (0 until a.length()).mapNotNull { i -> floats(a.optJSONArray(i))?.takeIf { it.size == 4 } } } ?: emptyList()
    // What is under a surface, down to the floor and back.
    val under = { line: String -> path(if (line.isEmpty()) null else "${line}V${h + 2}H-8Z") }
    val line = o.optString("line")
    val water = under(line)
    if (bars.isEmpty() && water == null) return null
    return Scene(w, h, under(o.optString("behind")), water, path(line), floats(o.optJSONArray("whale"))?.takeIf { it.size == 4 }, bars, o.optDouble("floor", 0.0).toFloat())
  }

  fun look(o: JSONObject?): Look? {
    val colors = o?.optJSONObject("colors") ?: return null
    val whale = o.optJSONObject("whale") ?: return null
    val body = whale.optJSONObject("body") ?: return null
    val box = floats(whale.optJSONArray("box"))?.takeIf { it.size == 4 && it[2] > 0 } ?: return null
    val outline = path(body.optString("d")) ?: return null
    outline.transform(matrix(body.optJSONArray("m")))
    val ops = whale.optJSONArray("ops") ?: return null
    val shapes = (0 until ops.length()).mapNotNull { i ->
      val s = ops.optJSONObject(i) ?: return@mapNotNull null
      val p = path(s.optString("d")) ?: return@mapNotNull null
      Shape(p, matrix(s.optJSONArray("m")), color(s, "f"), color(s, "s"), s.optDouble("w", 1.0).toFloat(), (s.optDouble("o", 1.0) * 255).toInt().coerceIn(0, 255), s.optBoolean("c"))
    }
    val none = Color.TRANSPARENT
    return Look(color(colors, "water") ?: none, color(colors, "behind") ?: none, color(colors, "line") ?: none, color(colors, "bar") ?: none, color(colors, "newest") ?: none, box, outline, shapes)
  }
}
