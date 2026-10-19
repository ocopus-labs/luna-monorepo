package com.ocopuslabs.capacitor.device

import android.content.Context
import android.content.pm.PackageManager
import android.os.Build
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyInfo
import android.security.keystore.KeyProperties
import android.security.keystore.StrongBoxUnavailableException
import java.security.KeyFactory
import java.security.KeyPairGenerator
import java.security.PrivateKey
import java.security.ProviderException
import java.security.Signature
import java.security.spec.ECGenParameterSpec

/**
 * The device's P-256 signing key (TAURI-03 device identity, native-apps-brief
 * §4.3), generated inside the Android Keystore: StrongBox (a separate secure
 * chip) when the device has one, else the TEE. The private key is not
 * exportable; [sign] is the only thing that touches it.
 *
 * P-256, not Ed25519: StrongBox only does P-256, and Keystore Ed25519 needs
 * Android 13+ KeyMint, while the app runs from Android 8 (minSdk 26). The API
 * accepts both (`DEVICE_KEY_ALGORITHMS`).
 */
internal class DeviceKeys(private val context: Context) {

    data class Info(val publicKey: String, val security: String)

    @Synchronized
    fun info(): Info? {
        val ks = TokenVault.keyStore()
        val cert = ks.getCertificate(ALIAS) ?: return null
        val key = ks.getKey(ALIAS, null) as? PrivateKey ?: return null
        return Info(SignatureFormat.base64(cert.publicKey.encoded), security(key))
    }

    @Synchronized
    fun create(): Info {
        clear()
        if (hasStrongBox(context)) {
            try {
                generate(strongBox = true)
                return info() ?: error("key missing after generation")
            } catch (e: StrongBoxUnavailableException) {
                // Advertised but busy or unsupported for this key: use the TEE.
            } catch (e: ProviderException) {
                // Some OEM StrongBox implementations throw this instead.
            }
        }
        generate(strongBox = false)
        return info() ?: error("key missing after generation")
    }

    @Synchronized
    fun clear() {
        privateKey = null
        val ks = TokenVault.keyStore()
        if (ks.containsAlias(ALIAS)) ks.deleteEntry(ALIAS)
    }

    /** base64url raw r||s ECDSA-SHA256 over the UTF-8 bytes of [payload], or null with no key. */
    fun sign(payload: String): String? {
        // The key handle is looked up once per process (perf plan §2.6.5);
        // the signing itself still happens in the Keystore every time.
        val key = privateKey
            ?: (TokenVault.keyStore().getKey(ALIAS, null) as? PrivateKey)?.also { privateKey = it }
            ?: return null
        val signer = Signature.getInstance("SHA256withECDSA")
        signer.initSign(key)
        signer.update(payload.toByteArray(Charsets.UTF_8))
        return SignatureFormat.base64Url(SignatureFormat.derToRaw(signer.sign()))
    }

    private fun generate(strongBox: Boolean) {
        privateKey = null
        val builder = KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_SIGN or KeyProperties.PURPOSE_VERIFY)
            .setAlgorithmParameterSpec(ECGenParameterSpec("secp256r1"))
            .setDigests(KeyProperties.DIGEST_SHA256)
        if (strongBox && Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) builder.setIsStrongBoxBacked(true)
        val generator = KeyPairGenerator.getInstance(KeyProperties.KEY_ALGORITHM_EC, TokenVault.ANDROID_KEYSTORE)
        generator.initialize(builder.build())
        generator.generateKeyPair()
    }

    private fun security(key: PrivateKey): String = try {
        val info = KeyFactory.getInstance(key.algorithm, TokenVault.ANDROID_KEYSTORE)
            .getKeySpec(key, KeyInfo::class.java)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            when (info.securityLevel) {
                KeyProperties.SECURITY_LEVEL_STRONGBOX -> "strongbox"
                KeyProperties.SECURITY_LEVEL_TRUSTED_ENVIRONMENT -> "tee"
                KeyProperties.SECURITY_LEVEL_SOFTWARE -> "software"
                else -> "unknown"
            }
        } else {
            @Suppress("DEPRECATION")
            if (info.isInsideSecureHardware) "tee" else "software"
        }
    } catch (e: Exception) {
        "unknown"
    }

    companion object {
        private const val ALIAS = "ocopus.device.p256.v1"

        /** The private key's Keystore handle (never its material), process-wide. */
        @Volatile
        private var privateKey: PrivateKey? = null

        fun hasStrongBox(context: Context): Boolean =
            Build.VERSION.SDK_INT >= Build.VERSION_CODES.P &&
                context.packageManager.hasSystemFeature(PackageManager.FEATURE_STRONGBOX_KEYSTORE)
    }
}
