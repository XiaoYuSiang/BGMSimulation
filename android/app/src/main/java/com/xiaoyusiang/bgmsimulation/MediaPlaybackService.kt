package com.xiaoyusiang.bgmsimulation

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.os.Build
import android.os.IBinder
import android.os.PowerManager
import android.support.v4.media.MediaMetadataCompat
import android.support.v4.media.session.MediaSessionCompat
import android.support.v4.media.session.PlaybackStateCompat
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat
import androidx.media.app.NotificationCompat.MediaStyle

class MediaPlaybackService : Service() {

    companion object {
        const val CHANNEL_ID = "bgmsim_media_playback"
        const val NOTIF_ID = 16350

        const val ACTION_UPDATE_STATE = "com.xiaoyusiang.bgmsimulation.ACTION_UPDATE_STATE"
        const val ACTION_TOGGLE_PLAY = "com.xiaoyusiang.bgmsimulation.ACTION_TOGGLE_PLAY"
        const val ACTION_STOP_SERVICE = "com.xiaoyusiang.bgmsimulation.ACTION_STOP_SERVICE"

        const val EXTRA_PLAYING = "playing"
        const val EXTRA_ENV_NAME = "envName"
        const val EXTRA_MUSIC_TITLE = "musicTitle"

        @Volatile
        var commandListener: ((String) -> Unit)? = null
    }

    private var mediaSession: MediaSessionCompat? = null
    private var wakeLock: PowerManager.WakeLock? = null
    private var audioManager: AudioManager? = null
    private var audioFocusRequest: AudioFocusRequest? = null
    private var isPlaying = false
    private var currentEnvName = "BGMSimulation"
    private var currentMusicTitle = ""

    override fun onCreate() {
        super.onCreate()
        ensureNotificationChannel()
        audioManager = getSystemService(Context.AUDIO_SERVICE) as? AudioManager

        val session = MediaSessionCompat(this, "BGMSimulationSession")
        session.setCallback(object : MediaSessionCompat.Callback() {
            override fun onPlay() {
                commandListener?.invoke("resumeAll")
            }

            override fun onPause() {
                commandListener?.invoke("pauseAll")
            }

            override fun onStop() {
                commandListener?.invoke("pauseAll")
                stopSelf()
            }

            override fun onSkipToNext() {
                commandListener?.invoke("nextTrack")
            }

            override fun onSkipToPrevious() {
                commandListener?.invoke("prevTrack")
            }
        })
        session.isActive = true
        mediaSession = session
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        when (intent?.action) {
            ACTION_TOGGLE_PLAY -> {
                commandListener?.invoke("togglePlay")
            }
            ACTION_STOP_SERVICE -> {
                commandListener?.invoke("pauseAll")
                abandonAudioFocus()
                releaseWakeLock()
                ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE)
                stopSelf()
                return START_NOT_STICKY
            }
            ACTION_UPDATE_STATE -> {
                isPlaying = intent.getBooleanExtra(EXTRA_PLAYING, false)
                currentEnvName = intent.getStringExtra(EXTRA_ENV_NAME) ?: "BGMSimulation"
                currentMusicTitle = intent.getStringExtra(EXTRA_MUSIC_TITLE) ?: ""

                if (isPlaying) {
                    requestAudioFocus()
                    acquireWakeLock()
                    updateMediaSessionState()
                    val notif = buildNotification()
                    val fgsType = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                        ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK
                    } else {
                        0
                    }
                    ServiceCompat.startForeground(this, NOTIF_ID, notif, fgsType)
                } else {
                    abandonAudioFocus()
                    releaseWakeLock()
                    updateMediaSessionState()
                    ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE)
                    stopSelf()
                    return START_NOT_STICKY
                }
            }
        }
        return START_STICKY
    }

    private fun requestAudioFocus() {
        val am = audioManager ?: return
        if (audioFocusRequest != null) return
        val attrs = AudioAttributes.Builder()
            .setUsage(AudioAttributes.USAGE_MEDIA)
            .setContentType(AudioAttributes.CONTENT_TYPE_MUSIC)
            .build()
        val req = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN)
            .setAudioAttributes(attrs)
            .setWillPauseWhenDucked(false)
            .setOnAudioFocusChangeListener { change ->
                if (change == AudioManager.AUDIOFOCUS_LOSS) {
                    commandListener?.invoke("pauseAll")
                }
            }
            .build()
        audioFocusRequest = req
        am.requestAudioFocus(req)
    }

    private fun abandonAudioFocus() {
        val am = audioManager ?: return
        val req = audioFocusRequest ?: return
        try {
            am.abandonAudioFocusRequest(req)
        } catch (_: Exception) {
        }
        audioFocusRequest = null
    }

    private fun acquireWakeLock() {
        if (wakeLock?.isHeld == true) return
        val pm = getSystemService(Context.POWER_SERVICE) as? PowerManager ?: return
        wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "bgmsim:audio_playback").apply {
            setReferenceCounted(false)
            acquire(8 * 60 * 60 * 1000L) // 8-hour safety timeout
        }
    }

    private fun releaseWakeLock() {
        try {
            if (wakeLock?.isHeld == true) {
                wakeLock?.release()
            }
        } catch (_: Exception) {
        }
        wakeLock = null
    }

    private fun updateMediaSessionState() {
        val session = mediaSession ?: return
        val stateCode = if (isPlaying) PlaybackStateCompat.STATE_PLAYING else PlaybackStateCompat.STATE_PAUSED
        val pbState = PlaybackStateCompat.Builder()
            .setActions(
                PlaybackStateCompat.ACTION_PLAY or
                    PlaybackStateCompat.ACTION_PAUSE or
                    PlaybackStateCompat.ACTION_PLAY_PAUSE or
                    PlaybackStateCompat.ACTION_STOP or
                    PlaybackStateCompat.ACTION_SKIP_TO_NEXT or
                    PlaybackStateCompat.ACTION_SKIP_TO_PREVIOUS
            )
            .setState(stateCode, PlaybackStateCompat.PLAYBACK_POSITION_UNKNOWN, 1.0f)
            .build()
        session.setPlaybackState(pbState)

        val title = if (currentMusicTitle.isNotBlank()) currentMusicTitle else currentEnvName
        val subtitle = if (currentMusicTitle.isNotBlank()) "BGMSimulation • $currentEnvName" else "BGMSimulation 3D 環境音景"
        session.setMetadata(
            MediaMetadataCompat.Builder()
                .putString(MediaMetadataCompat.METADATA_KEY_TITLE, title)
                .putString(MediaMetadataCompat.METADATA_KEY_ARTIST, subtitle)
                .build()
        )
    }

    private fun buildNotification(): Notification {
        val openIntent = Intent(this, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
        }
        val contentPi = PendingIntent.getActivity(
            this,
            0,
            openIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )

        val toggleIntent = Intent(this, MediaPlaybackService::class.java).apply {
            action = ACTION_TOGGLE_PLAY
        }
        val togglePi = PendingIntent.getService(
            this,
            1,
            toggleIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )

        val stopIntent = Intent(this, MediaPlaybackService::class.java).apply {
            action = ACTION_STOP_SERVICE
        }
        val stopPi = PendingIntent.getService(
            this,
            2,
            stopIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )

        val title = if (currentMusicTitle.isNotBlank()) currentMusicTitle else currentEnvName
        val text = if (currentMusicTitle.isNotBlank()) {
            "背景播放中 • $currentEnvName"
        } else {
            "3D 雙聲道環境音景背景播放中（0fps 省電模式）"
        }

        return NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_notification)
            .setContentTitle(title)
            .setContentText(text)
            .setContentIntent(contentPi)
            .setOngoing(isPlaying)
            .setSilent(true)
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .addAction(
                android.R.drawable.ic_media_pause,
                if (isPlaying) "暫停" else "播放",
                togglePi
            )
            .addAction(
                android.R.drawable.ic_menu_close_clear_cancel,
                "停止",
                stopPi
            )
            .setStyle(
                MediaStyle()
                    .setMediaSession(mediaSession?.sessionToken)
                    .setShowActionsInCompactView(0, 1)
            )
            .build()
    }

    private fun ensureNotificationChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val nm = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
            val ch = NotificationChannel(
                CHANNEL_ID,
                "BGMSimulation 背景音景播放",
                NotificationManager.IMPORTANCE_LOW
            ).apply {
                description = "維持鎖屏後的 3D 環境音與音樂混響播放"
                setShowBadge(false)
            }
            nm.createNotificationChannel(ch)
        }
    }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onDestroy() {
        abandonAudioFocus()
        releaseWakeLock()
        mediaSession?.isActive = false
        mediaSession?.release()
        mediaSession = null
        super.onDestroy()
    }
}
