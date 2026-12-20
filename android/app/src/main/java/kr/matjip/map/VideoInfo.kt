package kr.matjip.map

import org.json.JSONArray
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL

/** 유튜브 영상의 제목·채널·설명란을 가져와요 (앱 안에서는 브라우저 제한 없이 요청할 수 있어요). */
object VideoInfo {
    private val ID = Regex("""(?:youtu\.be/|v=|shorts/|embed/|live/)([\w-]{11})""")

    fun fetch(url: String): JSONObject {
        val id = ID.find(url)?.groupValues?.get(1) ?: return JSONObject().put("error", "유튜브 링크가 아니에요")
        val out = JSONObject().put("id", id).put("title", "").put("channel", "").put("description", "")
        // 1) next: 로그인 없이도 설명란을 돌려줘요
        runCatching {
            val j = post("next", id)
            findFirst(j, "videoPrimaryInfoRenderer")?.let { out.put("title", runs(it.optJSONObject("title"))) }
            findFirst(j, "videoOwnerRenderer")?.let { out.put("channel", runs(it.optJSONObject("title"))) }
            findFirst(j, "attributedDescription")?.let { out.put("description", it.optString("content")) }
        }
        // 2) 모자라면 player
        if (out.optString("description").isBlank() || out.optString("title").isBlank()) runCatching {
            val v = post("player", id).optJSONObject("videoDetails")
            if (v != null) {
                if (out.optString("title").isBlank()) out.put("title", v.optString("title"))
                if (out.optString("channel").isBlank()) out.put("channel", v.optString("author"))
                if (out.optString("description").isBlank()) out.put("description", v.optString("shortDescription"))
            }
        }
        return out
    }

    private fun post(endpoint: String, id: String): JSONObject {
        val body = JSONObject()
            .put("videoId", id)
            .put("context", JSONObject().put("client", JSONObject()
                .put("clientName", "WEB").put("clientVersion", "2.20241201.00.00").put("hl", "ko").put("gl", "KR")))
        val c = URL("https://www.youtube.com/youtubei/v1/$endpoint?prettyPrint=false").openConnection() as HttpURLConnection
        c.requestMethod = "POST"; c.doOutput = true
        c.connectTimeout = 10000; c.readTimeout = 15000
        c.setRequestProperty("Content-Type", "application/json")
        c.setRequestProperty("Accept-Language", "ko-KR,ko;q=0.9")
        c.outputStream.use { it.write(body.toString().toByteArray()) }
        if (c.responseCode != 200) throw RuntimeException("YouTube ${c.responseCode}")
        return JSONObject(c.inputStream.bufferedReader().readText())
    }

    private fun runs(o: JSONObject?): String {
        if (o == null) return ""
        o.optString("simpleText").takeIf { it.isNotEmpty() }?.let { return it }
        val r = o.optJSONArray("runs") ?: return ""
        return (0 until r.length()).joinToString("") { r.getJSONObject(it).optString("text") }
    }

    /** JSON 트리에서 key를 처음 만나는 곳을 찾아요 */
    private fun findFirst(node: Any?, key: String): JSONObject? {
        when (node) {
            is JSONObject -> {
                node.optJSONObject(key)?.let { return it }
                val keys = node.keys()
                while (keys.hasNext()) findFirst(node.opt(keys.next()), key)?.let { return it }
            }
            is JSONArray -> for (i in 0 until node.length()) findFirst(node.opt(i), key)?.let { return it }
        }
        return null
    }
}
