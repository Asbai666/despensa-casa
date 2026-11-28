package mx.ajm.despensa

import android.annotation.SuppressLint
import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.VibrationEffect
import android.os.Vibrator
import android.util.Base64
import android.webkit.JavascriptInterface
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.lifecycle.lifecycleScope
import com.google.mlkit.vision.barcode.common.Barcode
import com.google.mlkit.vision.codescanner.GmsBarcodeScannerOptions
import com.google.mlkit.vision.codescanner.GmsBarcodeScanning
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import java.security.SecureRandom

class MainActivity : AppCompatActivity() {
    private lateinit var web: WebView
    private var photoCb = 0

    private val takePhoto = registerForActivityResult(ActivityResultContracts.TakePicturePreview()) { bmp ->
        if (bmp != null) replyPhoto(photoCb, bmp) else reply(photoCb, JSONObject().put("ok", false).put("cancelled", true))
    }
    private val pickPhoto = registerForActivityResult(ActivityResultContracts.GetContent()) { uri ->
        if (uri == null) { reply(photoCb, JSONObject().put("ok", false).put("cancelled", true)); return@registerForActivityResult }
        lifecycleScope.launch {
            val bmp = withContext(Dispatchers.IO) { decode(uri) }
            if (bmp != null) replyPhoto(photoCb, bmp) else reply(photoCb, JSONObject().put("ok", false).put("error", "No pude abrir esa foto"))
        }
    }

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        photoCb = savedInstanceState?.getInt("photoCb") ?: 0
        web = WebView(this)
        setContentView(web)
        web.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            allowFileAccess = true
            textZoom = 100
        }
        if (Build.VERSION.SDK_INT >= 33) web.settings.isAlgorithmicDarkeningAllowed = false
        web.setBackgroundColor(0xFFF1F5FB.toInt())
        web.webChromeClient = WebChromeClient()
        web.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                val u = request.url
                if (u.scheme == "file") return false
                openExternal(u.toString()); return true
            }
        }
        web.addJavascriptInterface(Bridge(), "Android")
        web.loadUrl("file:///android_asset/index.html")
    }

    override fun onSaveInstanceState(out: Bundle) { super.onSaveInstanceState(out); out.putInt("photoCb", photoCb) }

    override fun onResume() { super.onResume(); emit("resume") }

    @Deprecated("Deprecated in Java")
    override fun onBackPressed() {
        web.evaluateJavascript("window.onBack ? window.onBack() : false") { r ->
            if (r != "true") @Suppress("DEPRECATION") super.onBackPressed()
        }
    }

    // ---------- respuestas a la interfaz ----------
    private fun reply(cb: Int, o: JSONObject) {
        if (cb == 0) return
        runOnUiThread { web.evaluateJavascript("window.__cb($cb, ${JSONObject.quote(o.toString())})", null) }
    }
    private fun emit(name: String) = runOnUiThread { web.evaluateJavascript("window.__event && window.__event(${JSONObject.quote(name)})", null) }

    private fun openExternal(url: String) {
        try { startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url))) } catch (e: ActivityNotFoundException) { }
    }

    private fun decode(uri: Uri): Bitmap? = try {
        val o = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        contentResolver.openInputStream(uri)?.use { BitmapFactory.decodeStream(it, null, o) }
        var s = 1; while (o.outWidth / (s * 2) >= 400 && o.outHeight / (s * 2) >= 400) s *= 2
        contentResolver.openInputStream(uri)?.use { BitmapFactory.decodeStream(it, null, BitmapFactory.Options().apply { inSampleSize = s }) }
    } catch (e: Exception) { null }

    /** Miniatura cuadrada de 240 px en JPEG, como data URL (cabe en una celda de la hoja). */
    private fun replyPhoto(cb: Int, src: Bitmap) {
        lifecycleScope.launch(Dispatchers.Default) {
            try {
                val side = minOf(src.width, src.height)
                val sq = Bitmap.createBitmap(src, (src.width - side) / 2, (src.height - side) / 2, side, side)
                val sc = Bitmap.createScaledBitmap(sq, 240, 240, true)
                val out = ByteArrayOutputStream(); sc.compress(Bitmap.CompressFormat.JPEG, 72, out)
                val b64 = Base64.encodeToString(out.toByteArray(), Base64.NO_WRAP)
                reply(cb, JSONObject().put("ok", true).put("foto", "data:image/jpeg;base64,$b64"))
            } catch (e: Exception) { reply(cb, JSONObject().put("ok", false).put("error", e.message ?: "Error con la foto")) }
        }
    }

    private fun prefs() = getSharedPreferences("despensa", Context.MODE_PRIVATE)
    private fun token(): String {
        val p = prefs(); var t = p.getString("token", "") ?: ""
        if (t.length < 16) {
            val abc = "abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789"; val r = SecureRandom()
            t = (1..32).map { abc[r.nextInt(abc.length)] }.joinToString(""); p.edit().putString("token", t).apply()
        }
        return t
    }

    // ---------- red ----------
    private fun post(url: String, body: String): String {
        val bytes = body.toByteArray(Charsets.UTF_8)
        val c = (URL(url).openConnection() as HttpURLConnection).apply {
            requestMethod = "POST"; doOutput = true; instanceFollowRedirects = false
            connectTimeout = 20_000; readTimeout = 90_000
            setRequestProperty("Content-Type", "text/plain; charset=utf-8")
            setFixedLengthStreamingMode(bytes.size)
        }
        c.outputStream.use { it.write(bytes) }
        var code = c.responseCode; var conn = c; var hops = 0
        // Apps Script responde con una redirección que se lee con GET
        while (code in 300..399 && hops < 5) {
            val loc = conn.getHeaderField("Location") ?: break
            conn.disconnect()
            conn = (URL(loc).openConnection() as HttpURLConnection).apply { instanceFollowRedirects = false; connectTimeout = 20_000; readTimeout = 90_000 }
            code = conn.responseCode; hops++
        }
        val text = (if (code in 200..299) conn.inputStream else conn.errorStream)?.bufferedReader()?.use { it.readText() } ?: ""
        conn.disconnect()
        if (code !in 200..299) throw IOException("Google respondió $code")
        if (text.contains("<html", true)) throw IllegalStateException("El servicio de Google no está publicado para \"Cualquier usuario\"")
        return text
    }

    private fun get(url: String): String {
        val c = (URL(url).openConnection() as HttpURLConnection).apply {
            connectTimeout = 12_000; readTimeout = 15_000
            setRequestProperty("User-Agent", "DespensaCasa/1.0 (Android; mx.ajm.despensa)")
        }
        val code = c.responseCode
        val text = (if (code in 200..299) c.inputStream else c.errorStream)?.bufferedReader()?.use { it.readText() } ?: ""
        c.disconnect(); if (code !in 200..299) throw IOException("HTTP $code"); return text
    }

    inner class Bridge {
        @JavascriptInterface fun config(): String = JSONObject()
            .put("url", prefs().getString("url", "")).put("token", token()).put("version", "1.0").toString()

        @JavascriptInterface fun setUrl(url: String) { prefs().edit().putString("url", url.trim()).apply() }

        /** Llama al servicio de Google con {action, ...}. Responde el JSON del servicio, o {ok:false, net:true} sin señal. */
        @JavascriptInterface fun call(cb: Int, json: String) {
            lifecycleScope.launch(Dispatchers.IO) {
                try {
                    val url = prefs().getString("url", "") ?: ""
                    if (!url.startsWith("https://script.google.com/")) throw IllegalStateException("Falta conectar tu hoja en Ajustes")
                    val o = JSONObject(json).put("token", token())
                    reply(cb, JSONObject(post(url, o.toString())))
                } catch (e: IOException) {
                    reply(cb, JSONObject().put("ok", false).put("net", true).put("error", e.message ?: "Sin conexión"))
                } catch (e: Exception) {
                    reply(cb, JSONObject().put("ok", false).put("error", e.message ?: e.javaClass.simpleName))
                }
            }
        }

        @JavascriptInterface fun scan(cb: Int) = runOnUiThread {
            val opts = GmsBarcodeScannerOptions.Builder()
                .setBarcodeFormats(Barcode.FORMAT_EAN_13, Barcode.FORMAT_EAN_8, Barcode.FORMAT_UPC_A, Barcode.FORMAT_UPC_E, Barcode.FORMAT_CODE_128, Barcode.FORMAT_CODE_39, Barcode.FORMAT_QR_CODE)
                .enableAutoZoom().build()
            GmsBarcodeScanning.getClient(this@MainActivity, opts).startScan()
                .addOnSuccessListener { b -> reply(cb, JSONObject().put("ok", true).put("code", b.rawValue ?: "")) }
                .addOnCanceledListener { reply(cb, JSONObject().put("ok", false).put("cancelled", true)) }
                .addOnFailureListener { e -> reply(cb, JSONObject().put("ok", false).put("error", "No se pudo abrir el escáner: " + (e.message ?: ""))) }
        }

        @JavascriptInterface fun photo(cb: Int, source: String) = runOnUiThread {
            photoCb = cb
            try { if (source == "gallery") pickPhoto.launch("image/*") else takePhoto.launch(null) }
            catch (e: Exception) { reply(cb, JSONObject().put("ok", false).put("error", "No hay app de cámara disponible")) }
        }

        /** Busca el nombre del producto por código de barras en Open Food Facts. */
        @JavascriptInterface fun lookup(cb: Int, code: String) {
            lifecycleScope.launch(Dispatchers.IO) {
                try {
                    val clean = code.filter { it.isLetterOrDigit() }
                    val t = get("https://world.openfoodfacts.org/api/v2/product/$clean.json?fields=product_name,product_name_es,brands,quantity,categories_tags")
                    val o = JSONObject(t); val p = o.optJSONObject("product")
                    if (o.optInt("status", 0) != 1 || p == null) reply(cb, JSONObject().put("ok", true).put("found", false))
                    else reply(cb, JSONObject().put("ok", true).put("found", true)
                        .put("nombre", p.optString("product_name_es").ifBlank { p.optString("product_name") })
                        .put("marca", p.optString("brands").split(",").firstOrNull()?.trim() ?: "")
                        .put("contenido", p.optString("quantity")))
                } catch (e: Exception) { reply(cb, JSONObject().put("ok", false).put("error", e.message ?: "Sin conexión")) }
            }
        }

        @JavascriptInterface fun share(text: String) = runOnUiThread {
            val i = Intent(Intent.ACTION_SEND).apply { type = "text/plain"; putExtra(Intent.EXTRA_TEXT, text); putExtra(Intent.EXTRA_SUBJECT, "Lista del súper") }
            startActivity(Intent.createChooser(i, "Enviar lista a…"))
        }

        @JavascriptInterface fun open(url: String) = runOnUiThread { if (url.startsWith("https://")) openExternal(url) }

        @JavascriptInterface fun vibrate() {
            val v = getSystemService(Vibrator::class.java) ?: return
            if (Build.VERSION.SDK_INT >= 26) v.vibrate(VibrationEffect.createOneShot(30, VibrationEffect.DEFAULT_AMPLITUDE))
        }
    }
}
