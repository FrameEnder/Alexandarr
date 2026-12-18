package io.github.frameender.alexandarr

import android.app.Application
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.net.wifi.WifiManager
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.PowerManager
import java.io.File

class App : Application() {
    lateinit var config: Config
    lateinit var disk: SafDisk
    lateinit var transfers: Transfers
    @Volatile var listener: (() -> Unit)? = null
    private val main = Handler(Looper.getMainLooper())

    override fun onCreate() {
        super.onCreate()
        Net.cacheDir = cacheDir
        config = Config(this)
        disk = SafDisk(this)
        transfers = Transfers(File(filesDir, "transfers"), disk, { config.server(it) }, { config.connections }) { listener?.invoke(); main.post { TransferService.refresh(this) } }
        getSystemService(NotificationManager::class.java).createNotificationChannel(NotificationChannel("transfers", "Transfers", NotificationManager.IMPORTANCE_LOW))
    }
}

/** Keeps transfers going while the app is in the background. */
class TransferService : Service() {
    private var wake: PowerManager.WakeLock? = null
    private var wifi: WifiManager.WifiLock? = null
    private val app get() = application as App

    override fun onBind(i: Intent?): IBinder? = null
    override fun onStartCommand(i: Intent?, flags: Int, id: Int): Int {
        live = this
        val n = note()
        if (Build.VERSION.SDK_INT >= 29) startForeground(1, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC) else startForeground(1, n)
        if (wake == null) {
            wake = getSystemService(PowerManager::class.java).newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "alexandarr:transfer").apply { acquire(6 * 3600 * 1000L) }
            @Suppress("DEPRECATION")
            wifi = applicationContext.getSystemService(WifiManager::class.java).createWifiLock(WifiManager.WIFI_MODE_FULL_HIGH_PERF, "alexandarr:transfer").apply { acquire() }
        }
        if (app.transfers.active().isEmpty()) finish()
        return START_NOT_STICKY
    }
    private fun note(): Notification {
        val a = app.transfers.active()
        val size = a.sumOf { it.j.optLong("size") }
        val done = a.sumOf { it.done.get() }
        return Notification.Builder(this, "transfers").setSmallIcon(R.drawable.ic_note).setOngoing(true).setOnlyAlertOnce(true)
            .setContentTitle(a.firstOrNull()?.j?.optString("title") ?: "Finishing").setContentText(if (a.size > 1) "and ${a.size - 1} more" else if (a.firstOrNull()?.up == true) "Uploading" else "Downloading")
            .setProgress(1000, if (size > 0) (done * 1000 / size).toInt() else 0, size == 0L)
            .setContentIntent(PendingIntent.getActivity(this, 0, Intent(this, MainActivity::class.java), PendingIntent.FLAG_IMMUTABLE)).build()
    }
    private fun finish() { stopForeground(STOP_FOREGROUND_REMOVE); stopSelf() }
    /** Android 15 and later allow six hours a day of this in the background. */
    override fun onTimeout(startId: Int, type: Int) { Thread { app.transfers.pauseAll("Android paused this after six hours in the background. Press Resume to carry on.") }.start(); finish() }
    override fun onDestroy() { live = null; wake?.takeIf { it.isHeld }?.release(); wifi?.takeIf { it.isHeld }?.release(); super.onDestroy() }

    companion object {
        private var live: TransferService? = null
        fun refresh(c: Context) {
            val app = c.applicationContext as App
            val s = live
            if (app.transfers.active().isNotEmpty()) {
                if (s != null) app.getSystemService(NotificationManager::class.java).notify(1, s.note())
                // Refused only when the app is in the background; transfers then run while Android allows.
                else runCatching { c.startForegroundService(Intent(c, TransferService::class.java)) }
            } else s?.finish()
        }
    }
}
