package kr.matjip.map

import android.annotation.SuppressLint
import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.ClipData
import android.content.ClipboardManager
import android.content.ContentValues
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Color
import android.media.MediaScannerConnection
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Environment
import android.os.SystemClock
import android.provider.MediaStore
import android.provider.Settings
import android.util.Base64
import android.view.View
import android.view.ViewGroup
import android.webkit.JavascriptInterface
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import android.widget.Toast
import androidx.core.content.FileProvider
import org.json.JSONObject
import java.io.File

class MainActivity : Activity() {

    private lateinit var web: WebView
    private lateinit var root: FrameLayout
    private lateinit var chrome: WebChromeClient
    private lateinit var updater: Updater
    private var fileCallback: ValueCallback<Array<Uri>>? = null
    private var cameraUri: Uri? = null // 카메라로 찍은 사진의 FileProvider 주소
    private var cameraFile: File? = null
    private var fullscreenView: View? = null
    private var fullscreenCallback: WebChromeClient.CustomViewCallback? = null
    private var backBusy = false // 웹에 뒤로가기를 묻고 답을 기다리는 동안 중복 실행 방지
    private var lastBackAt = 0L // 맨 처음 화면에서 뒤로 두 번 누르면 종료(2초 안)
    private val webHost = Uri.parse(BuildConfig.WEB_URL).host

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        web = WebView(this).apply { setBackgroundColor(Color.parseColor("#0E0E11")) }
        root = FrameLayout(this).apply {
            setBackgroundColor(Color.parseColor("#0E0E11"))
            addView(web, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
        }
        setContentView(root)
        updater = Updater(this, web)

        web.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            cacheMode = WebSettings.LOAD_DEFAULT
            mediaPlaybackRequiresUserGesture = false // 앱 안 유튜브 iframe(autoplay=1)이 소리와 함께 바로 재생되도록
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
        chrome = object : WebChromeClient() {
            override fun onShowFileChooser(view: WebView, cb: ValueCallback<Array<Uri>>, params: FileChooserParams): Boolean {
                fileCallback?.onReceiveValue(null)
                fileCallback = cb
                val types = (params.acceptTypes ?: arrayOf<String>()).filter { it.isNotBlank() }
                // 사진(image/*)은 카메라 촬영·갤러리 여럭 장, 그 밖(백업 JSON 등)은 예전처럼 문서 고르기(*/*)
                val wantsImage = params.isCaptureEnabled || types.any { it.startsWith("image/") }
                if (wantsImage) {
                    if (params.isCaptureEnabled && launchCamera()) return true
                    if (openImagePicker(allowMultiple = !params.isCaptureEnabled)) return true
                }
                return openDocumentPicker()
            }

            // 인앱 유튜브 iframe의 전체 화면 버튼
            override fun onShowCustomView(view: View, callback: WebChromeClient.CustomViewCallback) {
                if (fullscreenView != null) { callback.onCustomViewHidden(); return }
                fullscreenView = view
                fullscreenCallback = callback
                web.visibility = View.GONE
                root.addView(view, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
            }

            override fun onHideCustomView() {
                val view = fullscreenView ?: return
                root.removeView(view)
                web.visibility = View.VISIBLE
                fullscreenView = null
                fullscreenCallback?.onCustomViewHidden()
                fullscreenCallback = null
            }
        }
        web.webChromeClient = chrome

        val shared = sharedText(intent)
        web.loadUrl(if (shared != null) BuildConfig.WEB_URL + "?share=" + Uri.encode(shared) else BuildConfig.WEB_URL)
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

    /** 백업 JSON 불러오기 등 — 파일 관리자마다 MIME 형식이 달라서 모든 형식(*)으로 고르게 해요. */
    private fun openDocumentPicker(): Boolean {
        return try {
            val intent = Intent(Intent.ACTION_GET_CONTENT).apply {
                addCategory(Intent.CATEGORY_OPENABLE)
                type = "*/*"
            }
            startActivityForResult(Intent.createChooser(intent, "백업 파일 고르기"), REQ_FILES)
            true
        } catch (e: ActivityNotFoundException) {
            fileCallback = null; false
        }
    }

    /** 갤러리·사진 앱에서 고르기 — 여러 장 선택(allowMultiple)을 켜요. */
    private fun openImagePicker(allowMultiple: Boolean): Boolean {
        return try {
            val intent = Intent(Intent.ACTION_GET_CONTENT).apply {
                addCategory(Intent.CATEGORY_OPENABLE)
                type = "image/*"
                if (allowMultiple) putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true)
            }
            startActivityForResult(Intent.createChooser(intent, "사진 고르기"), REQ_FILES)
            true
        } catch (e: ActivityNotFoundException) {
            fileCallback = null; false
        }
    }

    /** 카메라 앱으로 사진 찍기 — cacheDir/camera 에 저장하고 FileProvider 주소로 웹에 넘겨요(카메라 권한 필요 없음). */
    private fun launchCamera(): Boolean {
        return try {
            val dir = File(cacheDir, "camera")
            if (!dir.exists()) dir.mkdirs()
            try {
                val old = System.currentTimeMillis() - 24 * 3600 * 1000L
                dir.listFiles()?.forEach { f -> if (f.isFile && f.lastModified() < old) f.delete() }
            } catch (_: Exception) {}
            val file = File(dir, "photo_${System.currentTimeMillis()}.jpg")
            val uri = FileProvider.getUriForFile(this, "$packageName.files", file)
            val intent = Intent(MediaStore.ACTION_IMAGE_CAPTURE).apply {
                putExtra(MediaStore.EXTRA_OUTPUT, uri)
                addFlags(Intent.FLAG_GRANT_WRITE_URI_PERMISSION or Intent.FLAG_GRANT_READ_URI_PERMISSION)
                clipData = ClipData.newUri(contentResolver, "photo", uri)
            }
            cameraFile = file
            cameraUri = uri
            startActivityForResult(intent, REQ_CAMERA)
            true
        } catch (e: Exception) { // 카메라 앱이 없거나 막히면 갤러리 고르기로 넘어가요
            cameraFile = null; cameraUri = null
            false
        }
    }

    private fun sendFileResult(uris: Array<Uri>?) {
        fileCallback?.onReceiveValue(uris)
        fileCallback = null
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
            sendFileResult(uris)
        } else if (requestCode == REQ_CAMERA) {
            val uri = cameraUri
            val file = cameraFile
            cameraUri = null; cameraFile = null
            val shot: Array<Uri>? = if (resultCode == RESULT_OK && uri != null && file != null && file.exists() && file.length() > 0) arrayOf(uri) else null
            sendFileResult(shot)
        } else super.onActivityResult(requestCode, resultCode, data)
    }

    @Deprecated("Activity API")
    override fun onBackPressed() {
        handleBack()
    }

    /** 뒤로가기: 유튜브 전체화면 → 웹 화면 한 단계씩(영상·시트·전체화면 지도·선택/필터) → 웹 히스토리 → 두 번 누르면 종료 */
    private fun handleBack() {
        if (fullscreenView != null) { chrome.onHideCustomView(); return }
        if (backBusy) return
        backBusy = true
        val js = "(function(){try{return (window.matjipBack && window.matjipBack()) === true}catch(e){return false}})()"
        web.evaluateJavascript(js) { result ->
            backBusy = false
            if (result == "true") { lastBackAt = 0L; return@evaluateJavascript } // 웹 화면 한 단계 닫음
            if (web.canGoBack()) { lastBackAt = 0L; web.goBack(); return@evaluateJavascript }
            val now = SystemClock.uptimeMillis()
            if (lastBackAt != 0L && now - lastBackAt <= 2000L) {
                lastBackAt = 0L
                finish()
            } else {
                lastBackAt = now
                Toast.makeText(this, "한 번 더 누르면 종료해요", Toast.LENGTH_SHORT).show()
            }
        }
    }

    override fun onResume() {
        super.onResume()
        updater.onResume()
    }

    inner class Bridge {
        @JavascriptInterface fun appVersion(): String = BuildConfig.VERSION_NAME

        /** 앱 버전 이름·코드 (JSON) — 웹 업데이트 확인에 사용 */
        @JavascriptInterface fun getAppVersion(): String {
            val o = JSONObject()
            o.put("versionName", BuildConfig.VERSION_NAME)
            o.put("versionCode", BuildConfig.VERSION_CODE)
            return o.toString()
        }

        /** 새 버전 APK 내려받아 설치 창 열기 (주소는 GitHub Releases·리다이렉트 호스트만 허용) */
        @JavascriptInterface fun downloadAndInstallApk(url: String, fileName: String) = updater.downloadAndInstall(url, fileName)

        @JavascriptInterface fun copy(text: String) {
            val cm = getSystemService(CLIPBOARD_SERVICE) as ClipboardManager
            cm.setPrimaryClip(ClipData.newPlainText("맛집 지도", text))
        }

        /** 백업 JSON(base64)을 휴대폰 '다운로드' 폴더에 저장하고 저장 위치를 돌려줘요 */
        @JavascriptInterface fun saveBase64File(fileName: String, base64: String, mime: String): String {
            val safeName = fileName.replace(Regex("[\\\\/:*?\"<>|]"), "_").ifBlank { "matjip-map-backup.json" }
            val type = mime.ifBlank { "application/octet-stream" }
            val bytes = Base64.decode(base64, Base64.DEFAULT)
            return try {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    val values = ContentValues().apply {
                        put(MediaStore.MediaColumns.DISPLAY_NAME, safeName)
                        put(MediaStore.MediaColumns.MIME_TYPE, type)
                        put(MediaStore.MediaColumns.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS)
                        put(MediaStore.MediaColumns.IS_PENDING, 1)
                    }
                    val resolver = contentResolver
                    val uri = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values)
                        ?: throw IllegalStateException("저장 위치를 만들지 못했어요")
                    resolver.openOutputStream(uri)?.use { it.write(bytes) }
                        ?: throw IllegalStateException("파일을 쓰지 못했어요")
                    values.clear()
                    values.put(MediaStore.MediaColumns.IS_PENDING, 0)
                    resolver.update(uri, values, null, null)
                    "Downloads/$safeName"
                } else {
                    val canPublic = checkSelfPermission(android.Manifest.permission.WRITE_EXTERNAL_STORAGE) == PackageManager.PERMISSION_GRANTED
                    val dir = if (canPublic) {
                        Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS)
                    } else {
                        getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS) ?: filesDir
                    }
                    if (!dir.exists()) dir.mkdirs()
                    val f = File(dir, safeName)
                    f.writeBytes(bytes)
                    if (canPublic) MediaScannerConnection.scanFile(this@MainActivity, arrayOf(f.absolutePath), arrayOf(type)) { _, _ -> }
                    f.absolutePath
                }
            } catch (e: Exception) {
                throw IllegalStateException(e.message ?: "저장하지 못했어요")
            }
        }

        /** 백업 JSON을 cacheDir/exports 에 쓰고 안드로이드 공유 시트로 보내요 */
        @JavascriptInterface fun shareBase64File(fileName: String, base64: String, mime: String): String {
            val safeName = fileName.replace(Regex("[\\\\/:*?\"<>|]"), "_").ifBlank { "matjip-map-backup.json" }
            val type = mime.ifBlank { "application/octet-stream" }
            val dir = File(cacheDir, "exports")
            if (!dir.exists()) dir.mkdirs()
            try {
                val old = System.currentTimeMillis() - 24 * 3600 * 1000L
                dir.listFiles()?.forEach { f -> if (f.isFile && f.lastModified() < old) f.delete() }
            } catch (_: Exception) {}
            val file = File(dir, safeName)
            file.writeBytes(Base64.decode(base64, Base64.DEFAULT))
            val uri = FileProvider.getUriForFile(this@MainActivity, "$packageName.files", file)
            val intent = Intent(Intent.ACTION_SEND).apply {
                this.type = type
                putExtra(Intent.EXTRA_STREAM, uri)
                putExtra(Intent.EXTRA_SUBJECT, safeName)
                addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                clipData = ClipData.newUri(contentResolver, safeName, uri)
            }
            try {
                runOnUiThread {
                    try {
                        startActivity(Intent.createChooser(intent, "맛집 지도 백업 공유"))
                    } catch (e: Exception) {
                        Toast.makeText(this@MainActivity, "공유 시트를 열지 못했어요", Toast.LENGTH_SHORT).show()
                    }
                }
                return "공유 시트"
            } catch (e: Exception) {
                throw IllegalStateException(e.message ?: "공유하지 못했어요")
            }
        }

        /** 외부 브라우저에서 링크 열기 (http/https만 허용) */
        @JavascriptInterface fun openExternal(url: String) {
            try {
                val u = Uri.parse(url)
                if (u.scheme == "https" || u.scheme == "http") runOnUiThread { openExternal(u) }
            } catch (_: Exception) {}
        }

        @JavascriptInterface fun openUrl(url: String) = openExternal(url)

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
        private const val REQ_CAMERA = 8
        private val OFFLINE_HTML = """
            <html><head><meta name="viewport" content="width=device-width,initial-scale=1"></head>
            <body style="background:#0e0e11;color:#f4f4f6;font-family:sans-serif;display:grid;place-items:center;height:90vh;text-align:center">
            <div><h2>인터넷에 연결되지 않았어요</h2><p style="color:#a3a3ad">연결을 확인한 뒤 다시 시도해 주세요.</p>
            <button onclick="location.replace('${BuildConfig.WEB_URL}')" style="height:48px;padding:0 22px;border:0;border-radius:14px;font-size:16px;font-weight:700">다시 시도</button></div>
            </body></html>""".trimIndent()
    }
}
