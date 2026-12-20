package kr.matjip.map

import android.annotation.SuppressLint
import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Intent
import android.graphics.Color
import android.net.Uri
import android.os.Bundle
import android.webkit.JavascriptInterface
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Toast
import org.json.JSONObject

class MainActivity : Activity() {

    private lateinit var web: WebView
    private lateinit var updater: Updater
    private var fileCallback: ValueCallback<Array<Uri>>? = null
    private val webHost = Uri.parse(BuildConfig.WEB_URL).host

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        web = WebView(this).apply { setBackgroundColor(Color.parseColor("#0E0E11")) }
        setContentView(web)
        updater = Updater(this) { msg -> sendToPage("matjipUpdateMessage", msg) }

        web.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            cacheMode = WebSettings.LOAD_DEFAULT
            mediaPlaybackRequiresUserGesture = true
        }
        web.addJavascriptInterface(Bridge(), "MatjipApp")
        web.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(view: WebView, req: WebResourceRequest): Boolean {
                val url = req.url
                // 우리 화면과 카카오 지도 SDK만 앱 안에서 열고, 나머지(카카오맵·유튜브·Claude 등)는 바깥 앱으로
                if (url.host == webHost && url.path.orEmpty().startsWith(Uri.parse(BuildConfig.WEB_URL).path.orEmpty())) return false
                openExternal(url)
                return true
            }

            override fun onReceivedError(view: WebView, req: WebResourceRequest, err: WebResourceError) {
                if (req.isForMainFrame) view.loadDataWithBaseURL(null, OFFLINE_HTML, "text/html", "utf-8", null)
            }
        }
        web.webChromeClient = object : WebChromeClient() {
            override fun onShowFileChooser(view: WebView, cb: ValueCallback<Array<Uri>>, params: FileChooserParams): Boolean {
                fileCallback?.onReceiveValue(null)
                fileCallback = cb
                return try {
                    startActivityForResult(params.createIntent().putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true), REQ_FILES)
                    true
                } catch (e: ActivityNotFoundException) {
                    fileCallback = null; false
                }
            }
        }

        val shared = sharedText(intent)
        web.loadUrl(if (shared != null) BuildConfig.WEB_URL + "?share=" + Uri.encode(shared) else BuildConfig.WEB_URL)
        updater.check(manual = false)
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        sharedText(intent)?.let { sendToPage("matjipShare", it) }
    }

    private fun sharedText(i: Intent?): String? =
        if (i?.action == Intent.ACTION_SEND) i.getStringExtra(Intent.EXTRA_TEXT) else null

    private fun sendToPage(fn: String, arg: String) {
        runOnUiThread { web.evaluateJavascript("window.$fn && window.$fn(${JSONObject.quote(arg)})", null) }
    }

    private fun openExternal(uri: Uri) {
        try {
            if (uri.scheme == "intent") {
                val i = Intent.parseUri(uri.toString(), Intent.URI_INTENT_SCHEME)
                try { startActivity(i) } catch (e: ActivityNotFoundException) {
                    i.getStringExtra("browser_fallback_url")?.let { startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(it))) }
                }
            } else startActivity(Intent(Intent.ACTION_VIEW, uri))
        } catch (e: Exception) {
            Toast.makeText(this, "열 수 있는 앱이 없어요", Toast.LENGTH_SHORT).show()
        }
    }

    @Deprecated("Activity API")
    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        if (requestCode == REQ_FILES) {
            val uris = when {
                resultCode != RESULT_OK || data == null -> null
                data.clipData != null -> Array(data.clipData!!.itemCount) { data.clipData!!.getItemAt(it).uri }
                data.data != null -> arrayOf(data.data!!)
                else -> null
            }
            fileCallback?.onReceiveValue(uris); fileCallback = null
        } else super.onActivityResult(requestCode, resultCode, data)
    }

    @Deprecated("Activity API")
    override fun onBackPressed() {
        if (web.canGoBack()) web.goBack() else super.onBackPressed()
    }

    override fun onResume() {
        super.onResume()
        updater.onResume()
    }

    inner class Bridge {
        @JavascriptInterface fun appVersion(): String = BuildConfig.VERSION_NAME

        @JavascriptInterface fun copy(text: String) {
            val cm = getSystemService(CLIPBOARD_SERVICE) as ClipboardManager
            cm.setPrimaryClip(ClipData.newPlainText("맛집 지도", text))
        }

        @JavascriptInterface fun checkUpdate(manual: Boolean) = updater.check(manual)

        @JavascriptInterface fun fetchVideo(url: String, callbackId: String) {
            kotlin.concurrent.thread {
                val json = runCatching { VideoInfo.fetch(url) }.getOrElse { JSONObject().put("error", it.message ?: "오류") }
                runOnUiThread {
                    web.evaluateJavascript("window.__videoCb && window.__videoCb[${JSONObject.quote(callbackId)}] && window.__videoCb[${JSONObject.quote(callbackId)}](${JSONObject.quote(json.toString())})", null)
                }
            }
        }

        @JavascriptInterface fun reloadFresh() = runOnUiThread {
            web.clearCache(true)
            web.loadUrl(BuildConfig.WEB_URL + "?v=" + System.currentTimeMillis())
        }
    }

    companion object {
        private const val REQ_FILES = 7
        private val OFFLINE_HTML = """
            <html><head><meta name="viewport" content="width=device-width,initial-scale=1"></head>
            <body style="background:#0e0e11;color:#f4f4f6;font-family:sans-serif;display:grid;place-items:center;height:90vh;text-align:center">
            <div><h2>인터넷에 연결되지 않았어요</h2><p style="color:#a3a3ad">연결을 확인한 뒤 다시 시도해 주세요.</p>
            <button onclick="location.replace('${BuildConfig.WEB_URL}')" style="height:48px;padding:0 22px;border:0;border-radius:14px;font-size:16px;font-weight:700">다시 시도</button></div>
            </body></html>""".trimIndent()
    }
}
