package kr.matjip.map

import android.app.Activity
import android.app.AlertDialog
import android.app.ProgressDialog
import android.content.Intent
import android.net.Uri
import android.provider.Settings
import androidx.core.content.FileProvider
import org.json.JSONObject
import java.io.File
import java.net.HttpURLConnection
import java.net.URL
import kotlin.concurrent.thread

/**
 * GitHub Releases의 최신 APK와 지금 버전을 비교해서, 새 버전이면 받아서 설치 화면을 띄워요.
 * 릴리스 태그는 GitHub Actions가 v1.0.<빌드번호> 형식으로 만들어요.
 */
class Updater(private val act: Activity, private val report: (String) -> Unit) {

    private var pendingApk: File? = null
    private var busy = false

    fun check(manual: Boolean) {
        if (busy) return
        busy = true
        thread {
            try {
                val rel = getJson("https://api.github.com/repos/${BuildConfig.GITHUB_REPO}/releases/latest")
                val tag = rel.getString("tag_name")
                val latest = tag.substringAfterLast('.').filter { it.isDigit() }.toIntOrNull() ?: 0
                val assets = rel.getJSONArray("assets")
                var apkUrl: String? = null
                for (i in 0 until assets.length()) {
                    val a = assets.getJSONObject(i)
                    if (a.getString("name").endsWith(".apk")) apkUrl = a.getString("browser_download_url")
                }
                if (latest > BuildConfig.VERSION_CODE && apkUrl != null) {
                    report("새 버전 1.0.$latest 이 있어요.")
                    act.runOnUiThread { ask(latest, rel.optString("body").take(600), apkUrl) }
                } else if (manual) {
                    report("최신 버전이에요 (${BuildConfig.VERSION_NAME}).")
                }
            } catch (e: Exception) {
                if (manual) report("업데이트를 확인하지 못했어요: ${e.message ?: "네트워크 오류"}")
            } finally {
                busy = false
            }
        }
    }

    private fun ask(version: Int, notes: String, url: String) {
        if (act.isFinishing) return
        AlertDialog.Builder(act)
            .setTitle("새 버전 1.0.$version")
            .setMessage(if (notes.isBlank()) "맛집 지도 새 버전이 나왔어요. 지금 업데이트할까요?" else notes)
            .setPositiveButton("업데이트") { _, _ -> download(version, url) }
            .setNegativeButton("나중에", null)
            .show()
    }

    @Suppress("DEPRECATION")
    private fun download(version: Int, url: String) {
        val dlg = ProgressDialog(act).apply {
            setTitle("업데이트 받는 중")
            setProgressStyle(ProgressDialog.STYLE_HORIZONTAL)
            max = 100; setCancelable(false); show()
        }
        thread {
            try {
                val dir = File(act.cacheDir, "updates").apply { mkdirs(); listFiles()?.forEach { it.delete() } }
                val out = File(dir, "matjip-$version.apk")
                val conn = URL(url).openConnection() as HttpURLConnection
                conn.instanceFollowRedirects = true
                val total = conn.contentLengthLong
                conn.inputStream.use { input ->
                    out.outputStream().use { o ->
                        val buf = ByteArray(64 * 1024); var done = 0L; var n: Int
                        while (input.read(buf).also { n = it } > 0) {
                            o.write(buf, 0, n); done += n
                            if (total > 0) act.runOnUiThread { dlg.progress = (done * 100 / total).toInt() }
                        }
                    }
                }
                act.runOnUiThread { dlg.dismiss(); install(out) }
            } catch (e: Exception) {
                act.runOnUiThread {
                    dlg.dismiss()
                    AlertDialog.Builder(act).setMessage("업데이트를 받지 못했어요: ${e.message}").setPositiveButton("확인", null).show()
                }
            }
        }
    }

    private fun install(apk: File) {
        if (!act.packageManager.canRequestPackageInstalls()) {
            pendingApk = apk
            AlertDialog.Builder(act)
                .setMessage("업데이트를 설치하려면 '이 출처 허용'을 켜 주세요. 켜고 돌아오면 설치가 이어져요.")
                .setPositiveButton("설정 열기") { _, _ ->
                    act.startActivity(Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:${act.packageName}")))
                }
                .setNegativeButton("취소", null)
                .show()
            return
        }
        pendingApk = null
        val uri = FileProvider.getUriForFile(act, "${act.packageName}.files", apk)
        act.startActivity(Intent(Intent.ACTION_VIEW).apply {
            setDataAndType(uri, "application/vnd.android.package-archive")
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)
        })
    }

    /** '이 출처 허용'을 켜고 돌아왔을 때 설치 이어 가기 */
    fun onResume() {
        val apk = pendingApk ?: return
        if (act.packageManager.canRequestPackageInstalls() && apk.exists()) install(apk)
    }

    private fun getJson(url: String): JSONObject {
        val c = URL(url).openConnection() as HttpURLConnection
        c.setRequestProperty("Accept", "application/vnd.github+json")
        c.connectTimeout = 10000; c.readTimeout = 15000
        if (c.responseCode != 200) throw RuntimeException("GitHub 응답 ${c.responseCode}")
        return JSONObject(c.inputStream.bufferedReader().readText())
    }
}
