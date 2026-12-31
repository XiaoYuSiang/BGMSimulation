package com.xiaoyusiang.bgmsimulation

import android.app.ActivityManager
import android.content.Context
import android.net.Uri
import android.os.Build
import android.webkit.JavascriptInterface
import org.json.JSONArray
import org.json.JSONObject
import java.io.File

class WebAppBridge(
    private val context: Context,
    private val onPickMusic: () -> Unit,
    private val onPlaybackChanged: (playing: Boolean, envName: String, musicTitle: String) -> Unit
) {

    private val lastStateFile: File get() = File(context.filesDir, "last_state.json")
    private val userScenesFile: File get() = File(context.filesDir, "user_scenes.json")
    private val musicDir: File get() = File(context.filesDir, "music").apply { mkdirs() }
    private val playlistMetaFile: File get() = File(musicDir, "playlist.json")

    private val audioExts = setOf(".mp3", ".wav", ".ogg", ".flac", ".m4a", ".aac", ".webm")

    @JavascriptInterface
    fun getDeviceProfile(): String {
        val am = context.getSystemService(Context.ACTIVITY_SERVICE) as? ActivityManager
        val memInfo = ActivityManager.MemoryInfo()
        am?.getMemoryInfo(memInfo)
        val ramGb = if (memInfo.totalMem > 0) {
            Math.round((memInfo.totalMem / (1024.0 * 1024.0 * 1024.0)) * 10.0) / 10.0
        } else {
            8.0
        }
        val cores = Runtime.getRuntime().availableProcessors()

        val root = JSONObject()
        root.put("version", "1.0.0-android")
        root.put("tierMode", "auto")
        root.put("tier", "balanced")
        root.put("trayAvailable", false)
        root.put("dataDir", context.filesDir.absolutePath)

        val hw = JSONObject()
        hw.put("os", "Android ${Build.VERSION.RELEASE} (API ${Build.VERSION.SDK_INT})")
        hw.put("arch", Build.SUPPORTED_ABIS.firstOrNull() ?: "arm64-v8a")
        hw.put("cpuCount", cores)
        hw.put("ramGb", ramGb)
        root.put("hardware", hw)

        val settings = JSONObject()
        settings.put("label", "Android 行動省電平衡")
        settings.put("canvasDprCap", 1.5)
        settings.put("weatherParticleScale", 0.65)
        settings.put("irMaxDurationSec", 2.4)
        root.put("settings", settings)
        return root.toString()
    }

    @JavascriptInterface
    fun loadLastState(): String {
        return try {
            if (lastStateFile.isFile) lastStateFile.readText(Charsets.UTF_8) else ""
        } catch (_: Exception) {
            ""
        }
    }

    @JavascriptInterface
    fun saveLastState(json: String) {
        try {
            lastStateFile.writeText(json, Charsets.UTF_8)
        } catch (_: Exception) {
        }
    }

    @JavascriptInterface
    fun loadUserScenes(): String {
        return try {
            if (userScenesFile.isFile) userScenesFile.readText(Charsets.UTF_8) else ""
        } catch (_: Exception) {
            ""
        }
    }

    @JavascriptInterface
    fun saveUserScenes(json: String) {
        try {
            userScenesFile.writeText(json, Charsets.UTF_8)
        } catch (_: Exception) {
        }
    }

    @JavascriptInterface
    fun getMusicPlaylist(): String {
        val meta = reconcilePlaylist()
        return meta.toString()
    }

    @JavascriptInterface
    fun setLastMusicTrack(name: String) {
        val meta = reconcilePlaylist()
        meta.put("lastTrackName", if (name.isBlank()) JSONObject.NULL else name)
        try {
            playlistMetaFile.writeText(meta.toString(2), Charsets.UTF_8)
        } catch (_: Exception) {
        }
    }

    @JavascriptInterface
    fun deleteMusicTrack(name: String): Boolean {
        val clean = File(name).name
        if (clean.isBlank() || clean == "." || clean == "..") return false
        val target = File(musicDir, clean)
        val ok = target.isFile && target.delete()
        reconcilePlaylist()
        return ok
    }

    @JavascriptInterface
    fun pickMusicFiles() {
        onPickMusic()
    }

    @JavascriptInterface
    fun onPlaybackStateChanged(json: String) {
        try {
            val obj = JSONObject(json)
            val playing = obj.optBoolean("playing", false)
            val envName = obj.optString("envName", "BGMSimulation")
            val musicTitle = obj.optString("musicTitle", "")
            onPlaybackChanged(playing, envName, musicTitle)
        } catch (_: Exception) {
        }
    }

    fun reconcilePlaylist(): JSONObject {
        val dir = musicDir
        var lastTrackName: String? = null
        val savedOrder = mutableListOf<String>()

        if (playlistMetaFile.isFile) {
            try {
                val raw = JSONObject(playlistMetaFile.readText(Charsets.UTF_8))
                val lt = raw.optString("lastTrackName", "")
                if (lt.isNotBlank()) lastTrackName = lt
                val arr = raw.optJSONArray("tracks")
                if (arr != null) {
                    for (i in 0 until arr.length()) {
                        val item = arr.optJSONObject(i) ?: continue
                        val n = item.optString("name", "")
                        if (n.isNotBlank()) savedOrder.add(n)
                    }
                }
            } catch (_: Exception) {
            }
        }

        val diskFiles = (dir.listFiles() ?: emptyArray())
            .filter { f ->
                f.isFile && audioExts.any { ext -> f.name.lowercase().endsWith(ext) }
            }
            .associateBy { it.name }

        val orderedFiles = mutableListOf<File>()
        val seen = mutableSetOf<String>()
        for (name in savedOrder) {
            val f = diskFiles[name]
            if (f != null && seen.add(name)) {
                orderedFiles.add(f)
            }
        }
        for (name in diskFiles.keys.sortedBy { it.lowercase() }) {
            val f = diskFiles[name] ?: continue
            if (seen.add(name)) {
                orderedFiles.add(f)
            }
        }

        if (lastTrackName != null && !diskFiles.containsKey(lastTrackName)) {
            lastTrackName = null
        }

        val tracksArr = JSONArray()
        for (f in orderedFiles) {
            val item = JSONObject()
            item.put("name", f.name)
            item.put("url", "https://appassets.androidplatform.net/user-music/${Uri.encode(f.name)}")
            item.put("sizeBytes", f.length())
            val dotIdx = f.name.lastIndexOf('.')
            item.put("ext", if (dotIdx >= 0) f.name.substring(dotIdx).lowercase() else "")
            tracksArr.put(item)
        }

        val result = JSONObject()
        result.put("version", 1)
        result.put("lastTrackName", lastTrackName ?: JSONObject.NULL)
        result.put("tracks", tracksArr)

        try {
            playlistMetaFile.writeText(result.toString(2), Charsets.UTF_8)
        } catch (_: Exception) {
        }
        return result
    }
}
