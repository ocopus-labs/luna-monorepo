//! TLS on the LAN (offline-write-brief §10.2, §10.3).
//!
//! **The hub's TLS key is its CNG device key.** The key the cloud
//! registered for the hub at pairing (TAURI-03) signs the TLS 1.3
//! handshake, through a rustls [`SigningKey`] that calls CNG's
//! `NCryptSignHash`; the private half never leaves Windows. The certificate
//! is self-signed by the same key (rcgen with a remote signer), so it
//! carries exactly the registered public key.
//!
//! Why not a separate hub TLS key bound to the device key: CNG signs with a
//! non-exportable key just fine (it is what every API request already does),
//! so a second key would only add a binding statement to issue, rotate and
//! verify, and a key file on disk to protect. One key = one thing to pin.
//!
//! **Tills pin that key.** The client verifier ignores CA chains and names:
//! it accepts the server only when the certificate's SPKI equals the hub's
//! registered SPKI from `devices/keys`, and then rustls verifies the TLS 1.3
//! `CertificateVerify` signature with that key, which proves the server
//! holds the registered private key. TLS 1.3 only, ECDSA P-256 only.

use std::sync::Arc;

use rustls::client::danger::{HandshakeSignatureValid, ServerCertVerified, ServerCertVerifier};
use rustls::crypto::CryptoProvider;
use rustls::pki_types::{CertificateDer, ServerName, UnixTime};
use rustls::server::{ClientHello, ResolvesServerCert};
use rustls::sign::{CertifiedKey, Signer, SigningKey};
use rustls::{DigitallySignedStruct, SignatureAlgorithm, SignatureScheme};

use super::signer::HubSigner;
use crate::error::{CmdError, CmdResult};

/// The ring provider (no aws-lc on the Windows build machines).
pub fn provider() -> Arc<CryptoProvider> {
    Arc::new(rustls::crypto::ring::default_provider())
}

/// The P-256 SPKI DER header (id-ecPublicKey, prime256v1, uncompressed point).
const P256_SPKI_PREFIX_LEN: usize = 26;

fn der_signature(raw: &[u8]) -> Option<Vec<u8>> {
    p256::ecdsa::Signature::from_slice(raw)
        .ok()
        .map(|s| s.to_der().as_bytes().to_vec())
}

/// The device key as an rcgen certificate signer.
struct CertSigner<'a> {
    signer: &'a dyn HubSigner,
    point: &'a [u8],
}

impl rcgen::PublicKeyData for CertSigner<'_> {
    fn der_bytes(&self) -> &[u8] {
        self.point
    }
    fn algorithm(&self) -> &'static rcgen::SignatureAlgorithm {
        &rcgen::PKCS_ECDSA_P256_SHA256
    }
}

impl rcgen::SigningKey for CertSigner<'_> {
    fn sign(&self, msg: &[u8]) -> Result<Vec<u8>, rcgen::Error> {
        let raw = self
            .signer
            .sign_p256(msg)
            .map_err(|_| rcgen::Error::RemoteKeyError)?;
        der_signature(&raw).ok_or(rcgen::Error::RemoteKeyError)
    }
}

/// A self-signed certificate over the device key (DER).
pub fn self_signed_cert(signer: &dyn HubSigner) -> CmdResult<CertificateDer<'static>> {
    let spki = signer.spki_der();
    if spki.len() != 91 || spki[P256_SPKI_PREFIX_LEN] != 0x04 {
        return Err(CmdError::new(
            "HUB_TLS",
            "The device key isn't a P-256 key.",
        ));
    }
    let point = &spki[P256_SPKI_PREFIX_LEN..];
    let mut params = rcgen::CertificateParams::new(vec!["luna-hub.local".to_owned()])
        .map_err(|_| CmdError::new("HUB_TLS", "Couldn't make the hub certificate."))?;
    params.distinguished_name = rcgen::DistinguishedName::new();
    params.distinguished_name.push(
        rcgen::DnType::CommonName,
        format!("Luna hub {}", signer.device_id()),
    );
    let cert = params
        .self_signed(&CertSigner { signer, point })
        .map_err(|_| CmdError::new("HUB_TLS", "Couldn't sign the hub certificate."))?;
    Ok(cert.der().clone())
}

/// rustls server key backed by the device key.
struct DeviceTlsKey {
    signer: Arc<dyn HubSigner>,
}

impl std::fmt::Debug for DeviceTlsKey {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("DeviceTlsKey")
    }
}

impl SigningKey for DeviceTlsKey {
    fn choose_scheme(&self, offered: &[SignatureScheme]) -> Option<Box<dyn Signer>> {
        offered
            .contains(&SignatureScheme::ECDSA_NISTP256_SHA256)
            .then(|| {
                Box::new(DeviceTlsSigner {
                    signer: Arc::clone(&self.signer),
                }) as Box<dyn Signer>
            })
    }
    fn algorithm(&self) -> SignatureAlgorithm {
        SignatureAlgorithm::ECDSA
    }
}

struct DeviceTlsSigner {
    signer: Arc<dyn HubSigner>,
}

impl std::fmt::Debug for DeviceTlsSigner {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("DeviceTlsSigner")
    }
}

impl Signer for DeviceTlsSigner {
    fn sign(&self, message: &[u8]) -> Result<Vec<u8>, rustls::Error> {
        let raw = self
            .signer
            .sign_p256(message)
            .map_err(|_| rustls::Error::General("device key signing failed".into()))?;
        der_signature(&raw).ok_or_else(|| rustls::Error::General("bad device signature".into()))
    }
    fn scheme(&self) -> SignatureScheme {
        SignatureScheme::ECDSA_NISTP256_SHA256
    }
}

#[derive(Debug)]
struct OneCert(Arc<CertifiedKey>);

impl ResolvesServerCert for OneCert {
    fn resolve(&self, _hello: ClientHello<'_>) -> Option<Arc<CertifiedKey>> {
        Some(Arc::clone(&self.0))
    }
}

/// The hub's server config: TLS 1.3, the device key, its self-signed cert.
pub fn server_config(signer: Arc<dyn HubSigner>) -> CmdResult<Arc<rustls::ServerConfig>> {
    let cert = self_signed_cert(signer.as_ref())?;
    let key = Arc::new(DeviceTlsKey { signer });
    let certified = Arc::new(CertifiedKey::new(vec![cert], key));
    let mut config = rustls::ServerConfig::builder_with_provider(provider())
        .with_protocol_versions(&[&rustls::version::TLS13])
        .map_err(|_| CmdError::new("HUB_TLS", "TLS 1.3 isn't available."))?
        .with_no_client_auth()
        .with_cert_resolver(Arc::new(OneCert(certified)));
    config.alpn_protocols = vec![b"http/1.1".to_vec()];
    Ok(Arc::new(config))
}

/// A till's verifier: the hub's registered key, nothing else.
#[derive(Debug)]
pub struct PinnedHubKey {
    spki: Vec<u8>,
    provider: Arc<CryptoProvider>,
}

impl ServerCertVerifier for PinnedHubKey {
    fn verify_server_cert(
        &self,
        end_entity: &CertificateDer<'_>,
        _intermediates: &[CertificateDer<'_>],
        _server_name: &ServerName<'_>,
        _ocsp: &[u8],
        _now: UnixTime,
    ) -> Result<ServerCertVerified, rustls::Error> {
        let parsed = rustls::server::ParsedCertificate::try_from(end_entity)?;
        if parsed.subject_public_key_info().as_ref() != self.spki.as_slice() {
            return Err(rustls::Error::InvalidCertificate(
                rustls::CertificateError::ApplicationVerificationFailure,
            ));
        }
        Ok(ServerCertVerified::assertion())
    }

    fn verify_tls12_signature(
        &self,
        _message: &[u8],
        _cert: &CertificateDer<'_>,
        _dss: &DigitallySignedStruct,
    ) -> Result<HandshakeSignatureValid, rustls::Error> {
        Err(rustls::Error::PeerIncompatible(
            rustls::PeerIncompatible::Tls12NotOffered,
        ))
    }

    fn verify_tls13_signature(
        &self,
        message: &[u8],
        cert: &CertificateDer<'_>,
        dss: &DigitallySignedStruct,
    ) -> Result<HandshakeSignatureValid, rustls::Error> {
        // `cert` passed `verify_server_cert`, so its key is the pinned key.
        rustls::crypto::verify_tls13_signature(
            message,
            cert,
            dss,
            &self.provider.signature_verification_algorithms,
        )
    }

    fn supported_verify_schemes(&self) -> Vec<SignatureScheme> {
        vec![SignatureScheme::ECDSA_NISTP256_SHA256]
    }
}

/// A till's client config pinned to the hub's registered SPKI DER.
pub fn pinned_client_config(hub_spki: &[u8]) -> CmdResult<Arc<rustls::ClientConfig>> {
    let provider = provider();
    let verifier = Arc::new(PinnedHubKey {
        spki: hub_spki.to_vec(),
        provider: Arc::clone(&provider),
    });
    let mut config = rustls::ClientConfig::builder_with_provider(provider)
        .with_protocol_versions(&[&rustls::version::TLS13])
        .map_err(|_| CmdError::new("HUB_TLS", "TLS 1.3 isn't available."))?
        .dangerous()
        .with_custom_certificate_verifier(verifier)
        .with_no_client_auth();
    config.alpn_protocols = vec![b"http/1.1".to_vec()];
    Ok(Arc::new(config))
}

/// The name a till asks for (the pin, not the name, is what's checked).
pub fn hub_server_name() -> ServerName<'static> {
    ServerName::try_from("luna-hub.local").expect("valid name")
}
