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
                    syncForegroundService(playing, envName, musicTitle)
                }
            }
        )

        val musicDir = File(filesDir, "music").apply { mkdirs() }
        val assetLoader = WebViewAssetLoader.Builder()
            .addPathHandler("/user-music/", UserMusicPathHandler(musicDir))
            .addPathHandler("/", WebViewAssetLoader.AssetsPathHandler(this))
            .build()

        webView.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            mediaPlaybackRequiresUserGesture = false
            allowFileAccess = false
            allowContentAccess = false
            cacheMode = WebSettings.LOAD_NO_CACHE
            useWideViewPort = true
            loadWithOverviewMode = true
        }

        webView.addJavascriptInterface(bridge, "BGMSimAndroid")
        webView.webChromeClient = WebChromeClient()
        webView.webViewClient = object : WebViewClient() {
            override fun shouldInterceptRequest(
                view: WebView?,
                request: WebResourceRequest
            ): WebResourceResponse? {
                return assetLoader.shouldInterceptRequest(request.url)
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

    private class UserMusicPathHandler(private val musicDir: File) : WebViewAssetLoader.PathHandler {
        private val mimeMap = mapOf(
            ".mp3" to "audio/mpeg",
            ".wav" to "audio/wav",
            ".ogg" to "audio/ogg",
            ".flac" to "audio/flac",
            ".m4a" to "audio/mp4",
            ".aac" to "audio/aac",
            ".webm" to "audio/webm"
        )

        override fun handle(path: String): WebResourceResponse? {
            return try {
                val clean = File(Uri.decode(path)).name
                if (clean.isBlank() || clean == "." || clean == "..") return null
                val target = File(musicDir, clean).canonicalFile
                if (!target.path.startsWith(musicDir.canonicalPath) || !target.isFile) return null
                val dot = target.name.lastIndexOf('.')
                val ext = if (dot >= 0) target.name.substring(dot).lowercase() else ""
                val mime = mimeMap[ext] ?: "application/octet-stream"
                val headers = mapOf(
                    "Accept-Ranges" to "bytes",
                    "Cache-Control" to "no-store"
                )
                WebResourceResponse(mime, null, 200, "OK", headers, FileInputStream(target))
            } catch (_: Exception) {
                null
            }
        }
    }
}
