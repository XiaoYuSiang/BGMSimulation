package com.xiaoyusiang.bgmsimulation

import android.Manifest
import android.annotation.SuppressLint
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.provider.OpenableColumns
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.ContextCompat
import androidx.webkit.WebViewAssetLoader
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.io.FilterInputStream
import java.io.InputStream

class MainActivity : AppCompatActivity() {

    private lateinit var webView: WebView
    private lateinit var bridge: WebAppBridge
    private var isAudioPlaying = false

    private val notifPermissionLauncher =
        registerForActivityResult(ActivityResultContracts.RequestPermission()) { _ -> }

    private val musicPickerLauncher =
        registerForActivityResult(ActivityResultContracts.OpenMultipleDocuments()) { uris: List<Uri> ->
            if (uris.isEmpty()) return@registerForActivityResult
            importMusicUris(uris)
        }

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        requestNotificationPermissionIfNeeded()

        webView = WebView(this)
        setContentView(webView)

        bridge = WebAppBridge(
            context = this,
            onPickMusic = {
                runOnUiThread {
                    musicPickerLauncher.launch(arrayOf("audio/*"))
                }
            },
            onPlaybackChanged = { playing, envName, musicTitle ->
                isAudioPlaying = playing
                runOnUiThread {
                    updateRendererPriority(playing)
                    syncForegroundService(playing, envName, musicTitle)
                }
            }
        )

        val musicDir = File(filesDir, "music").apply { mkdirs() }
        val assetLoader = WebViewAssetLoader.Builder()
            .addPathHandler("/", WebViewAssetLoader.AssetsPathHandler(this))
            .build()

        webView.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            mediaPlaybackRequiresUserGesture = false
            allowFileAccess = false
            allowContentAccess = false
            cacheMode = WebSettings.LOAD_DEFAULT
            useWideViewPort = true
            loadWithOverviewMode = true
        }
        webView.setRendererPriorityPolicy(WebView.RENDERER_PRIORITY_IMPORTANT, true)

        webView.addJavascriptInterface(bridge, "BGMSimAndroid")
        webView.webChromeClient = WebChromeClient()
        webView.webViewClient = object : WebViewClient() {
            override fun shouldInterceptRequest(
                view: WebView?,
                request: WebResourceRequest
            ): WebResourceResponse? {
                val url = request.url
                if (url.host == "appassets.androidplatform.net" && url.path?.startsWith("/user-music/") == true) {
                    val relName = url.path!!.removePrefix("/user-music/")
                    return serveUserMusicWithRange(musicDir, relName, request.requestHeaders["Range"] ?: request.requestHeaders["range"])
                }
                return assetLoader.shouldInterceptRequest(url)
            }
        }

        MediaPlaybackService.commandListener = { cmd ->
            runOnUiThread {
                webView.evaluateJavascript("window.__bgmsimControl?.$cmd?.();", null)
            }
        }

        webView.loadUrl("https://appassets.androidplatform.net/index.html")
    }

    private fun requestNotificationPermissionIfNeeded() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            val granted = ContextCompat.checkSelfPermission(
                this,
                Manifest.permission.POST_NOTIFICATIONS
            ) == PackageManager.PERMISSION_GRANTED
            if (!granted) {
                notifPermissionLauncher.launch(Manifest.permission.POST_NOTIFICATIONS)
            }
        }
    }

    private fun syncForegroundService(playing: Boolean, envName: String, musicTitle: String) {
        val intent = Intent(this, MediaPlaybackService::class.java).apply {
            action = MediaPlaybackService.ACTION_UPDATE_STATE
            putExtra(MediaPlaybackService.EXTRA_PLAYING, playing)
            putExtra(MediaPlaybackService.EXTRA_ENV_NAME, envName)
            putExtra(MediaPlaybackService.EXTRA_MUSIC_TITLE, musicTitle)
        }
        try {
            if (playing) {
                ContextCompat.startForegroundService(this, intent)
            } else {
                startService(intent)
            }
        } catch (_: Exception) {
        }
    }

    private fun importMusicUris(uris: List<Uri>) {
        val musicDir = File(filesDir, "music").apply { mkdirs() }
        Thread {
            for (uri in uris) {
                try {
                    val displayName = resolveDisplayName(uri) ?: "track_${System.currentTimeMillis()}.mp3"
                    val safeName = File(displayName).name.replace(Regex("[\\\\/:*?\"<>|]"), "_")
                    val target = File(musicDir, safeName)
                    contentResolver.openInputStream(uri)?.use { input ->
                        FileOutputStream(target).use { output ->
                            input.copyTo(output)
                        }
                    }
                } catch (_: Exception) {
                }
            }
            bridge.reconcilePlaylist()
            runOnUiThread {
                webView.evaluateJavascript("window.__bgmsimOnAndroidMusicUpdated?.();", null)
            }
        }.start()
    }

    private fun resolveDisplayName(uri: Uri): String? {
        contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { cursor ->
            if (cursor.moveToFirst()) {
                val idx = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME)
                if (idx >= 0) return cursor.getString(idx)
            }
        }
        return uri.lastPathSegment
    }

    override fun onPause() {
        super.onPause()
        // Keep WebView timers alive while audio is playing in background Foreground Service;
        // pause timers when idle to minimize battery consumption.
        if (!isAudioPlaying) {
            webView.pauseTimers()
        }
    }

    override fun onResume() {
        super.onResume()
        webView.resumeTimers()
    }

    override fun onDestroy() {
        MediaPlaybackService.commandListener = null
        if (!isAudioPlaying) {
            stopService(Intent(this, MediaPlaybackService::class.java))
        }
        webView.destroy()
        super.onDestroy()
    }

    private fun updateRendererPriority(playing: Boolean) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            try {
                // Keep renderer on high-priority scheduling while audio plays in background
                webView.setRendererPriorityPolicy(WebView.RENDERER_PRIORITY_IMPORTANT, !playing)
            } catch (_: Exception) {
            }
        }
    }

    private fun serveUserMusicWithRange(musicDir: File, rawPath: String, rangeHeader: String?): WebResourceResponse? {
        val mimeMap = mapOf(
            ".mp3" to "audio/mpeg",
            ".wav" to "audio/wav",
            ".ogg" to "audio/ogg",
            ".flac" to "audio/flac",
            ".m4a" to "audio/mp4",
            ".aac" to "audio/aac",
            ".webm" to "audio/webm"
        )
        return try {
            val clean = File(Uri.decode(rawPath)).name
            if (clean.isBlank() || clean == "." || clean == "..") return null
            val target = File(musicDir, clean).canonicalFile
            if (!target.path.startsWith(musicDir.canonicalPath) || !target.isFile) return null
            val fileSize = target.length()
            val dot = target.name.lastIndexOf('.')
            val ext = if (dot >= 0) target.name.substring(dot).lowercase() else ""
            val mime = mimeMap[ext] ?: "application/octet-stream"

            var start = 0L
            var end = if (fileSize > 0) fileSize - 1 else 0L
            var statusCode = 200
            var reason = "OK"

            if (!rangeHeader.isNullOrBlank() && rangeHeader.startsWith("bytes=") && fileSize > 0) {
                val spec = rangeHeader.removePrefix("bytes=").substringBefore(',').trim()
                val parts = spec.split('-', limit = 2)
                if (parts.size == 2) {
                    val p0 = parts[0].trim()
                    val p1 = parts[1].trim()
                    if (p0.isEmpty() && p1.isNotEmpty()) {
                        val suffix = p1.toLongOrNull() ?: 0L
                        start = maxOf(0L, fileSize - suffix)
                        end = fileSize - 1
                        statusCode = 206
                        reason = "Partial Content"
                    } else if (p0.isNotEmpty()) {
                        start = p0.toLongOrNull() ?: 0L
                        end = if (p1.isNotEmpty()) p1.toLongOrNull() ?: (fileSize - 1) else fileSize - 1
                        if (start in 0..end && end < fileSize) {
                            statusCode = 206
                            reason = "Partial Content"
                        } else {
                            start = 0L
                            end = fileSize - 1
                        }
                    }
                }
            }

            val contentLength = if (fileSize > 0) (end - start + 1) else 0L
            val headers = mutableMapOf(
                "Accept-Ranges" to "bytes",
                "Content-Length" to contentLength.toString(),
                "Cache-Control" to "no-store"
            )
            if (statusCode == 206) {
                headers["Content-Range"] = "bytes $start-$end/$fileSize"
            }

            val fis = FileInputStream(target)
            if (start > 0) {
                var remaining = start
                while (remaining > 0) {
                    val skipped = fis.skip(remaining)
                    if (skipped <= 0) break
                    remaining -= skipped
                }
            }
            val stream = BoundedInputStream(fis, contentLength)
            WebResourceResponse(mime, null, statusCode, reason, headers, stream)
        } catch (_: Exception) {
            null
        }
    }

    private class BoundedInputStream(input: InputStream, private var remaining: Long) : FilterInputStream(input) {
        override fun read(): Int {
            if (remaining <= 0) return -1
            val b = super.read()
            if (b != -1) remaining -= 1
            return b
        }

        override fun read(b: ByteArray, off: Int, len: Int): Int {
            if (remaining <= 0) return -1
            val toRead = minOf(len.toLong(), remaining).toInt()
            val n = super.read(b, off, toRead)
            if (n > 0) remaining -= n
            return n
        }
    }
}
