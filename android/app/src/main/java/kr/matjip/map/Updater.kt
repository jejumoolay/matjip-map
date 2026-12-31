package kr.matjip.map

import android.app.Activity
import android.content.ClipData
import android.content.Intent
import android.net.Uri
import android.provider.Settings
import android.webkit.WebView
import androidx.core.content.FileProvider
import org.json.JSONObject
import java.io.File
import java.net.HttpURLConnection
import java.net.URL

/**
 * 인앱 자동 업그레이드 — GitHub Releases(jejumoolay/matjip-map)의 최신 APK만 내려받아 설치 창을 열어요.
 * - 허용 주소: https://github.com/jejumoolay/matjip-map/releases/... 와 그 리다이렉트 호스트
 *   (objects.githubusercontent.com, release-assets.githubusercontent.com)만. 리다이렉트도 매 단계 다시 검사해요(최대 5회).
 * - 진행 상황은 window.matjipUpdateProgress(percent, status, message)로 웹에 알려요.
 *   status: downloading | need_permission | installing | error
 * - 버전 확인·안내 모달은 웹(updater.js)이 맡고, 여기서는 다운로드·권한 안내·설치만 담당해요.
 */
class Updater(private val act: Activity, private val web: WebView) {

    private var pendingApk: File? = null

    private fun post(percent: Int, status: String, message: String) {
        val js = "window.matjipUpdateProgress && window.matjipUpdateProgress(${percent.coerceIn(0, 100)}," +
            JSONObject.quote(status) + "," + JSONObject.quote(message) + ")"
        act.runOnUiThread { try { web.evaluateJavascript(js, null) } catch (_: Exception) {} }
    }

    companion object {
        private const val REPO = "jejumoolay/matjip-map"

        /** 이 앱의 GitHub Releases와 그 다운로드 리다이렉트 호스트만 https로 허용해요. */
        @JvmStatic
        fun isAllowedUrl(u: URL): Boolean {
            if (u.protocol != "https") return false
            val host = u.host.lowercase()
            if (host == "github.com") return u.path.orEmpty().startsWith("/$REPO/releases/")
            return host == "objects.githubusercontent.com" || host == "release-assets.githubusercontent.com"
        }
    }

    /** 새 버전 APK를 cacheDir/updates에 내려받아 설치 창을 엽니다. */
    fun downloadAndInstall(url: String, fileName: String) {
        Thread {
            var conn: HttpURLConnection? = null
            try {
                var current = URL(url)
                if (!isAllowedUrl(current)) {
                    post(0, "error", "허용되지 않은 주소라 업데이트를 내려받지 않았어요.")
                    return@Thread
                }
                val base = fileName.substringAfterLast('/').substringAfterLast('\\')
                val safeName = if (Regex("^[A-Za-z0-9._-]{1,80}\\.apk$").matches(base)) base else "matjip-map-update.apk"
                val dir = File(act.cacheDir, "updates").apply { mkdirs() }
                try { dir.listFiles()?.forEach { f -> if (f.isFile && f.name != safeName) f.delete() } } catch (_: Exception) {}
                val tmp = File(dir, safeName + ".part")
                val target = File(dir, safeName)
                post(0, "downloading", "다운로드를 시작해요…")
                // 리다이렉트는 직접 따라가며 매 단계 주소를 다시 검사해요.
                var code: Int
                var hops = 0
                while (true) {
                    val c = (current.openConnection() as HttpURLConnection).apply {
                        requestMethod = "GET"
                        connectTimeout = 15000
                        readTimeout = 60000
                        instanceFollowRedirects = false
                        setRequestProperty("Accept", "application/octet-stream")
                        setRequestProperty("User-Agent", "MatjipMap-Updater")
                    }
                    conn = c
                    code = c.responseCode
                    if (code in 300..399) {
                        val loc = c.getHeaderField("Location")
                        try { c.disconnect() } catch (_: Exception) {}
                        if (loc.isNullOrBlank() || hops >= 5) {
                            post(0, "error", "다운로드에 실패했어요 (HTTP $code). 릴리스 페이지에서 직접 받아 주세요.")
                            return@Thread
                        }
                        val next = URL(current, loc)
                        if (!isAllowedUrl(next)) {
                            post(0, "error", "허용되지 않은 주소라 업데이트를 내려받지 않았어요.")
                            return@Thread
                        }
                        current = next
                        hops++
                        continue
                    }
                    break
                }
                if (code !in 200..299) {
                    post(0, "error", "다운로드에 실패했어요 (HTTP $code). 릴리스 페이지에서 직접 받아 주세요.")
                    return@Thread
                }
                val total = conn!!.contentLengthLong
                var read = 0L
                var lastPct = -1
                conn!!.inputStream.use { input ->
                    tmp.outputStream().use { out ->
                        val buf = ByteArray(32 * 1024)
                        while (true) {
                            val n = input.read(buf)
                            if (n < 0) break
                            out.write(buf, 0, n)
                            read += n
                            if (total > 0) {
                                val pct = ((read * 100) / total).toInt().coerceIn(0, 100)
                                if (pct != lastPct) {
                                    lastPct = pct
                                    post(pct, "downloading", "다운로드 중… $pct%")
                                }
                            }
                        }
                    }
                }
                if (read <= 0 || (total > 0 && read < total)) {
                    tmp.delete()
                    post(0, "error", "다운로드가 중간에 끊겼어요. 다시 시도해 주세요.")
                    return@Thread
                }
                if (target.exists()) target.delete()
                if (!tmp.renameTo(target)) { tmp.copyTo(target, true); tmp.delete() }
                post(100, "downloading", "다운로드 완료")
                act.runOnUiThread { install(target) }
            } catch (e: Exception) {
                post(0, "error", "업데이트를 내려받지 못했어요: " + (e.message ?: e.javaClass.simpleName))
            } finally {
                try { conn?.disconnect() } catch (_: Exception) {}
            }
        }.start()
    }

    /** 내려받은 APK를 설치 창으로 열어요. REQUEST_INSTALL_PACKAGES('이 출처 허용')가 없으면 권한 화면을 열고 안내해요. */
    private fun install(apk: File) {
        try {
            if (!act.packageManager.canRequestPackageInstalls()) {
                pendingApk = apk
                post(100, "need_permission", "설치 권한을 켠 뒤 다시 눌러 주세요")
                try {
                    act.startActivity(Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:${act.packageName}")))
                } catch (_: Exception) {
                    act.startActivity(Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES))
                }
                return
            }
            pendingApk = null
            val uri = FileProvider.getUriForFile(act, "${act.packageName}.files", apk)
            act.startActivity(Intent(Intent.ACTION_VIEW).apply {
                setDataAndType(uri, "application/vnd.android.package-archive")
                addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)
                clipData = ClipData.newUri(act.contentResolver, apk.name, uri)
            })
            post(100, "installing", "설치 창을 열었어요. ‘설치’를 눌러 주세요")
        } catch (e: Exception) {
            post(100, "error", "설치 창을 열지 못했어요: " + (e.message ?: e.javaClass.simpleName))
        }
    }

    /** '이 출처 허용'을 켜고 돌아왔을 때 설치 이어 가기 */
    fun onResume() {
        val apk = pendingApk ?: return
        if (act.packageManager.canRequestPackageInstalls() && apk.exists()) install(apk)
    }
}
