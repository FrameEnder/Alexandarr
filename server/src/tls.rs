//! HTTPS is on from the first start: without a certificate of your own, the server makes one and
//! keeps it. The apps remember its fingerprint, so nobody can quietly take the server's place.
use anyhow::{Context, Result};
use rustls::pki_types::{CertificateDer, PrivateKeyDer};
use std::{path::{Path, PathBuf}, sync::Arc};

pub struct Cert { pub config: Arc<rustls::ServerConfig>, pub fingerprint: String }

pub fn load(data: &Path, cert: Option<String>, key: Option<String>, hosts: Option<String>) -> Result<Cert> {
    let (c, k): (PathBuf, PathBuf) = match (cert, key) {
        (Some(c), Some(k)) => (c.into(), k.into()),
        (None, None) => {
            let d = data.join("tls");
            let (c, k) = (d.join("cert.pem"), d.join("key.pem"));
            if !c.exists() || !k.exists() { make(&d, &c, &k, hosts)?; }
            (c, k)
        }
        _ => anyhow::bail!("set both ALEXANDARR_CERT and ALEXANDARR_KEY, or neither"),
    };
    let chain: Vec<CertificateDer> = rustls_pemfile::certs(&mut &*std::fs::read(&c).with_context(|| format!("reading {c:?}"))?).collect::<Result<_, _>>()?;
    let key: PrivateKeyDer = rustls_pemfile::private_key(&mut &*std::fs::read(&k).with_context(|| format!("reading {k:?}"))?)?.context("no private key in the key file")?;
    let fp = crate::auth::sha256_hex(chain.first().context("no certificate in the certificate file")?);
    let mut config = rustls::ServerConfig::builder().with_no_client_auth().with_single_cert(chain, key)?;
    config.alpn_protocols = vec![b"h2".to_vec(), b"http/1.1".to_vec()];
    Ok(Cert { config: Arc::new(config), fingerprint: fp.as_bytes().chunks(2).map(|b| std::str::from_utf8(b).unwrap().to_uppercase()).collect::<Vec<_>>().join(":") })
}

fn make(dir: &Path, c: &Path, k: &Path, hosts: Option<String>) -> Result<()> {
    use std::os::unix::fs::PermissionsExt;
    std::fs::create_dir_all(dir)?;
    let mut names = vec!["localhost".to_string(), "127.0.0.1".into(), "::1".into(), "alexandarr".into()];
    names.extend(hosts.unwrap_or_default().split(',').map(|h| h.trim().to_string()).filter(|h| !h.is_empty()));
    let mut p = rcgen::CertificateParams::new(names)?;
    p.distinguished_name.push(rcgen::DnType::CommonName, "Alexandarr");
    p.not_before = rcgen::date_time_ymd(2025, 1, 1);
    p.not_after = rcgen::date_time_ymd(2045, 1, 1);
    let key = rcgen::KeyPair::generate()?;
    let cert = p.self_signed(&key)?;
    std::fs::write(k, "")?;
    std::fs::set_permissions(k, std::fs::Permissions::from_mode(0o600))?;
    std::fs::write(k, key.serialize_pem())?;
    std::fs::write(c, cert.pem())?;
    Ok(())
}
