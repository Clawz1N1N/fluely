package com.fluely.mobile

import android.Manifest
import android.app.Activity
import android.content.Intent
import android.media.projection.MediaProjectionManager
import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.provider.Settings
import androidx.activity.result.ActivityResult
import androidx.core.content.ContextCompat
import app.tauri.annotation.ActivityCallback
import app.tauri.annotation.Command
import app.tauri.annotation.Permission
import app.tauri.annotation.PermissionCallback
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin

@TauriPlugin(permissions = [Permission(strings = [Manifest.permission.RECORD_AUDIO], alias = "microphone")])
class FluelyMobilePlugin(private val activity: Activity) : Plugin(activity) {
    private fun statusObject() = JSObject().apply {
        put("microphone", ContextCompat.checkSelfPermission(activity, Manifest.permission.RECORD_AUDIO) == android.content.pm.PackageManager.PERMISSION_GRANTED)
        put("overlay", Settings.canDrawOverlays(activity))
        put("playback", FluelyCaptureService.instance?.playback == true)
        put("recording", FluelyCaptureService.instance?.recording == true)
        put("overlayVisible", FluelyCaptureService.instance?.overlayVisible == true)
    }
    @Command fun status(invoke: Invoke) { invoke.resolve(statusObject()) }
    @Command fun systemLocale(invoke: Invoke) { invoke.resolve(JSObject().apply { put("language", java.util.Locale.getDefault().language) }) }
    @Command fun requestMicrophone(invoke: Invoke) { requestPermissionForAlias("microphone", invoke, "microphoneResult") }
    @PermissionCallback fun microphoneResult(invoke: Invoke) { invoke.resolve(statusObject()) }
    @Command fun requestOverlay(invoke: Invoke) {
        startActivityForResult(invoke, Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION, Uri.parse("package:${activity.packageName}")), "overlayResult")
    }
    @ActivityCallback fun overlayResult(invoke: Invoke, result: ActivityResult) { invoke.resolve(statusObject()) }
    private fun start(action: String, invoke: Invoke) {
        try {
            if (!activity.hasWindowFocus()) { invoke.reject("Open Fluely before starting a foreground service"); return }
            ContextCompat.startForegroundService(activity, Intent(activity, FluelyCaptureService::class.java).setAction(action))
            // Wait for the foreground service before the UI refreshes its controls.
            val handler = Handler(Looper.getMainLooper())
            val deadline = android.os.SystemClock.elapsedRealtime() + 5000
            handler.post(object: Runnable {
                override fun run() {
                    val service=FluelyCaptureService.instance
                    val ready=if(action==FluelyCaptureService.MICROPHONE) service?.recording==true else service?.overlayVisible==true
                    if(ready) invoke.resolve(statusObject())
                    else if(android.os.SystemClock.elapsedRealtime()>=deadline) invoke.reject("Foreground service did not start")
                    else handler.postDelayed(this,75)
                }
            })
        } catch (failure: Exception) { invoke.reject(failure.message ?: "Cannot start Fluely service") }
    }
    @Command fun showOverlay(invoke: Invoke) {
        if (!Settings.canDrawOverlays(activity)) { invoke.reject("Allow display over other apps in Android settings first"); return }
        start(FluelyCaptureService.OVERLAY, invoke)
    }
    @Command fun hideOverlay(invoke: Invoke) { FluelyCaptureService.instance?.hideOverlay(); invoke.resolve(statusObject()) }
    @Command fun startMicrophone(invoke: Invoke) {
        if (ContextCompat.checkSelfPermission(activity, Manifest.permission.RECORD_AUDIO) != android.content.pm.PackageManager.PERMISSION_GRANTED) { invoke.reject("Allow microphone permission first"); return }
        if (FluelyCaptureService.instance?.recording == true) { invoke.reject("Microphone is already recording"); return }
        start(FluelyCaptureService.MICROPHONE, invoke)
    }
    @Command fun stopMicrophone(invoke: Invoke) {
        val service = FluelyCaptureService.instance ?: run { invoke.reject("Microphone service is not running"); return }
        Thread {
            try { val audio = service.stopRecording(); activity.runOnUiThread { invoke.resolve(JSObject().apply { put("audioBase64", audio); put("mime", "audio/wav") }) } }
            catch (failure: Exception) { activity.runOnUiThread { invoke.reject(failure.message ?: "Cannot finish recording") } }
        }.start()
    }
    @Command fun dictate(invoke: Invoke) {
        val intent = Intent(android.speech.RecognizerIntent.ACTION_RECOGNIZE_SPEECH)
            .putExtra(android.speech.RecognizerIntent.EXTRA_LANGUAGE_MODEL, android.speech.RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
        try { startActivityForResult(invoke,intent,"speechResult") }
        catch (_: Exception) { invoke.reject("Install a speech recognizer on this device") }
    }
    @ActivityCallback fun speechResult(invoke: Invoke, result: ActivityResult) {
        val text = result.data?.getStringArrayListExtra(android.speech.RecognizerIntent.EXTRA_RESULTS)?.firstOrNull()
        if (text.isNullOrBlank()) invoke.reject("No speech detected")
        else invoke.resolve(JSObject().apply { put("text",text) })
    }
    @Command fun liveFrame(invoke: Invoke) {
        val image = FluelyCaptureService.instance?.latest()
        if(image == null) invoke.reject("Android screen sharing ended or stalled")
        else invoke.resolve(JSObject().apply { put("imageBase64",image) })
    }
    @Command fun endVideo(invoke: Invoke) {
        activity.runOnUiThread { FluelyCaptureService.instance?.endVideo(); invoke.resolve() }
    }
    @Command fun beginVideo(invoke: Invoke) { consent(invoke,"videoResult") }
    @Command fun beginPlayback(invoke: Invoke) {
        if(android.os.Build.VERSION.SDK_INT < 29){invoke.reject("System audio requires Android 10 or newer"); return}
        consent(invoke,"playbackResult")
    }
    @Command fun captureScreen(invoke: Invoke) { consent(invoke,"screenResult") }
    private fun consent(invoke: Invoke, callback: String) {
        if (FluelyCaptureService.instance?.projecting == true) { invoke.reject("Stop current screen sharing first"); return }
        if (FluelyCaptureService.captureReply != null) { invoke.reject("A screen request is already pending"); return }
        val manager = activity.getSystemService(MediaProjectionManager::class.java)
        startActivityForResult(invoke, manager.createScreenCaptureIntent(), callback)
    }
    @ActivityCallback fun screenResult(invoke: Invoke, result: ActivityResult) { project(invoke,result,"still") }
    @ActivityCallback fun videoResult(invoke: Invoke, result: ActivityResult) { project(invoke,result,"video") }
    @ActivityCallback fun playbackResult(invoke: Invoke, result: ActivityResult) { project(invoke,result,"playback") }
    private fun project(invoke: Invoke, result: ActivityResult, mode: String) {
        val consent = result.data
        if (result.resultCode != Activity.RESULT_OK || consent == null) { invoke.reject("Screen capture consent was declined"); return }
        if (FluelyCaptureService.captureReply != null) { invoke.reject("A screen request is already pending"); return }
        val reply: (String?, String?) -> Unit = { image, error -> activity.runOnUiThread {
            if (image != null) invoke.resolve(JSObject().apply { put("imageBase64", image); put("mime", "image/jpeg") }) else invoke.reject(error ?: "Screen capture stopped")
        } }
        FluelyCaptureService.captureReply = reply
        try {
            ContextCompat.startForegroundService(activity, Intent(activity, FluelyCaptureService::class.java).setAction(FluelyCaptureService.SCREEN).putExtra("mode",mode).putExtra("consent", consent).putExtra("resultCode", result.resultCode))
            Handler(Looper.getMainLooper()).postDelayed({ if (FluelyCaptureService.captureReply === reply) FluelyCaptureService.failCapture("Screen capture timed out") }, 15000)
        } catch (failure: Exception) { FluelyCaptureService.failCapture(failure.message ?: "Cannot start screen capture") }
    }
}
