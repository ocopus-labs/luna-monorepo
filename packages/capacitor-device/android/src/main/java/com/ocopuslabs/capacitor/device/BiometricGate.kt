package com.ocopuslabs.capacitor.device

import android.os.Build
import android.os.SystemClock
import androidx.biometric.BiometricManager
import androidx.biometric.BiometricManager.Authenticators.BIOMETRIC_STRONG
import androidx.biometric.BiometricManager.Authenticators.BIOMETRIC_WEAK
import androidx.biometric.BiometricManager.Authenticators.DEVICE_CREDENTIAL
import androidx.biometric.BiometricPrompt
import androidx.core.content.ContextCompat
import androidx.fragment.app.FragmentActivity

/**
 * The optional biometric gate on the session token (native-apps-brief §2.2,
 * §4.3; NAT-03 ships the API, NAT-08's owner re-lock the UI).
 *
 * When on, the token can't be read until the user passes the system prompt
 * (a strong biometric, or the device screen lock as the fallback). Unlocked
 * lasts for the app process, until [lock], or until the app has been in the
 * background for [RELOCK_AFTER_MS]. Concurrent requests share one prompt.
 *
 * App-level, not a Keystore user-auth binding on the key: a Keystore binding
 * would invalidate the token whenever a fingerprint is added and would need a
 * prompt per decryption. That stronger mode is a follow-up if owners want it.
 */
internal class BiometricGate(private val activity: () -> FragmentActivity?) {

    @Volatile var unlocked = false
        private set
    private var backgroundedAt = 0L
    private val waiters = mutableListOf<(Result) -> Unit>()
    private var prompting = false

    enum class Result { OK, CANCELLED, FAILED, UNAVAILABLE }

    data class Status(val available: Boolean, val reason: String?)

    fun status(): Status {
        val act = activity() ?: return Status(false, "unknown")
        return when (BiometricManager.from(act).canAuthenticate(authenticators())) {
            BiometricManager.BIOMETRIC_SUCCESS -> Status(true, null)
            BiometricManager.BIOMETRIC_ERROR_NO_HARDWARE -> Status(false, "no_hardware")
            BiometricManager.BIOMETRIC_ERROR_HW_UNAVAILABLE -> Status(false, "hardware_unavailable")
            BiometricManager.BIOMETRIC_ERROR_NONE_ENROLLED -> Status(false, "none_enrolled")
            BiometricManager.BIOMETRIC_ERROR_SECURITY_UPDATE_REQUIRED -> Status(false, "security_update_required")
            BiometricManager.BIOMETRIC_ERROR_UNSUPPORTED -> Status(false, "unsupported")
            else -> Status(false, "unknown")
        }
    }

    fun lock() {
        unlocked = false
    }

    fun onPause() {
        backgroundedAt = SystemClock.elapsedRealtime()
    }

    fun onResume() {
        if (backgroundedAt > 0 && SystemClock.elapsedRealtime() - backgroundedAt > RELOCK_AFTER_MS) unlocked = false
        backgroundedAt = 0
    }

    /** Show the prompt (or join the one showing); [done] runs on the main thread. */
    fun authenticate(title: String, subtitle: String?, done: (Result) -> Unit) {
        val act = activity()
        if (act == null || !status().available) {
            done(Result.UNAVAILABLE)
            return
        }
        act.runOnUiThread {
            waiters.add(done)
            if (prompting) return@runOnUiThread
            prompting = true
            val prompt = BiometricPrompt(
                act,
                ContextCompat.getMainExecutor(act),
                object : BiometricPrompt.AuthenticationCallback() {
                    override fun onAuthenticationSucceeded(result: BiometricPrompt.AuthenticationResult) {
                        unlocked = true
                        finish(Result.OK)
                    }

                    override fun onAuthenticationError(errorCode: Int, errString: CharSequence) {
                        finish(
                            when (errorCode) {
                                BiometricPrompt.ERROR_USER_CANCELED,
                                BiometricPrompt.ERROR_NEGATIVE_BUTTON,
                                BiometricPrompt.ERROR_CANCELED,
                                -> Result.CANCELLED
                                else -> Result.FAILED
                            },
                        )
                    }
                    // onAuthenticationFailed (one bad finger) keeps the prompt open.
                },
            )
            val info = BiometricPrompt.PromptInfo.Builder()
                .setTitle(title)
                .apply { if (!subtitle.isNullOrBlank()) setSubtitle(subtitle) }
                .setAllowedAuthenticators(authenticators())
                .build()
            prompt.authenticate(info)
        }
    }

    private fun finish(result: Result) {
        prompting = false
        val pending = waiters.toList()
        waiters.clear()
        pending.forEach { it(result) }
    }

    /** Strong biometric or the screen lock; Android 9–10 can't combine STRONG with the credential. */
    private fun authenticators(): Int =
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) BIOMETRIC_STRONG or DEVICE_CREDENTIAL
        else BIOMETRIC_WEAK or DEVICE_CREDENTIAL

    companion object {
        const val RELOCK_AFTER_MS = 5 * 60_000L
    }
}
