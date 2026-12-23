use anyhow::{ensure, Context, Result};
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use std::{
    fs,
    io::Write,
    path::Path,
    ptr::{null, null_mut},
    time::{Duration, Instant},
};
use windows_sys::Win32::{Foundation::LocalFree, Security::Cryptography::*};
use zeroize::{Zeroize, Zeroizing};

pub const PATTERN: &str = "Noise_IK_25519_ChaChaPoly_BLAKE2s";
pub struct Identity {
    bytes: Zeroizing<Vec<u8>>,
    pub pin: String,
}
pub(crate) fn dpapi(bytes: &[u8], seal: bool) -> Result<Zeroizing<Vec<u8>>> {
    let input = CRYPT_INTEGER_BLOB {
        cbData: bytes.len().try_into()?,
        pbData: bytes.as_ptr().cast_mut(),
    };
    let mut out = CRYPT_INTEGER_BLOB {
        cbData: 0,
        pbData: null_mut(),
    };
    // DPAPI owns the output until LocalFree. Use the current Windows user, never machine scope.
    unsafe {
        let ok = if seal {
            CryptProtectData(
                &input,
                null(),
                null(),
                null(),
                null(),
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut out,
            )
        } else {
            CryptUnprotectData(
                &input,
                null_mut(),
                null(),
                null(),
                null(),
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut out,
            )
        };
        if ok == 0 {
            return Err(std::io::Error::last_os_error()).context(
                "Windows could not unlock Twinframe credentials. Use the original Windows account.",
            );
        }
        ensure!(!out.pbData.is_null(), "Missing Windows protected data");
        let buf = std::slice::from_raw_parts_mut(out.pbData, out.cbData as usize);
        let result = Zeroizing::new(buf.to_vec());
        buf.zeroize();
        LocalFree(out.pbData.cast());
        Ok(result)
    }
}
impl Identity {
    pub fn load(path: &Path) -> Result<Self> {
        let file = path.with_file_name("host.dpapi");
        let memory = path == Path::new(":memory:");
        let bytes = if !memory && file.exists() {
            ensure!(file.metadata()?.len() <= 16384, "Invalid identity length");
            dpapi(&fs::read(&file)?, false)?
        } else {
            let mut pair = snow::Builder::new(PATTERN.parse()?).generate_keypair()?;
            let mut all = Zeroizing::new(pair.private.clone());
            pair.private.zeroize();
            all.extend_from_slice(&pair.public);
            if !memory {
                let protected = dpapi(&all, true)?;
                let mut f = fs::File::create_new(file)?;
                f.write_all(&protected)?;
                f.sync_all()?;
            }
            all
        };
        ensure!(bytes.len() == 64, "Invalid host identity");
        Ok(Self {
            pin: URL_SAFE_NO_PAD.encode(&bytes[32..]),
            bytes,
        })
    }
    pub fn responder(&self) -> Result<snow::HandshakeState> {
        Ok(snow::Builder::new(PATTERN.parse()?)
            .prologue(b"Twinframe/v2")?
            .local_private_key(&self.bytes[..32])?
            .build_responder()?)
    }
}
pub struct Budget {
    started: Instant,
    used: usize,
    max: usize,
    window: Duration,
}
impl Budget {
    pub fn new(max: usize, seconds: u64) -> Self {
        Self {
            started: Instant::now(),
            used: 0,
            max,
            window: Duration::from_secs(seconds),
        }
    }
    pub fn allow(&mut self) -> bool {
        if self.started.elapsed() >= self.window {
            self.started = Instant::now();
            self.used = 0;
        }
        if self.used >= self.max {
            return false;
        }
        self.used += 1;
        true
    }
}
// Keep an open read-only handle until CreateProcess returns. Deny concurrent writes and replacement.
pub fn verified_helper(path: &Path, kind: crate::funnel::Mode) -> Result<fs::File> {
    use sha2::{Digest, Sha256};
    use std::os::windows::fs::OpenOptionsExt;
    let expected = match kind {
        crate::funnel::Mode::Tailscale => {
            "fc78417d49bd955197727e1fc9c39ec314982f6320849511d377e3fe8f3cc6ce"
        }
        crate::funnel::Mode::Cloudflare => {
            "6957105acaf646bd45a85f651057bde93738a7124dc41d6324f8abfe530a7264"
        }
        _ => anyhow::bail!("Unknown helper"),
    };
    let mut f = fs::File::options()
        .read(true)
        .share_mode(1)
        .open(path)
        .context("Install the supported tunnel helper")?;
    ensure!(
        f.metadata()?.len() <= 150 * 1024 * 1024,
        "Unexpected helper size"
    );
    let mut hash = Sha256::new();
    std::io::copy(&mut f, &mut hash)?;
    ensure!(
        format!("{:x}", hash.finalize()) == expected,
        "Unrecognized tunnel helper. Use a Twinframe release supporting your installed version."
    );
    Ok(f)
}

// The OS closes this handle even if the desktop process crashes.
pub struct Job(std::os::windows::io::OwnedHandle);
impl Job {
    pub fn attach(child: &std::process::Child) -> Result<Self> {
        use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};
        use windows_sys::Win32::System::JobObjects::*;
        unsafe {
            let handle = CreateJobObjectW(null(), null());
            if handle.is_null() {
                return Err(std::io::Error::last_os_error().into());
            }
            let job = Self(OwnedHandle::from_raw_handle(handle));
            let mut info: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = std::mem::zeroed();
            info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
            if SetInformationJobObject(
                job.0.as_raw_handle(),
                JobObjectExtendedLimitInformation,
                (&info as *const JOBOBJECT_EXTENDED_LIMIT_INFORMATION).cast(),
                std::mem::size_of_val(&info) as u32,
            ) == 0
                || AssignProcessToJobObject(job.0.as_raw_handle(), child.as_raw_handle()) == 0
            {
                return Err(std::io::Error::last_os_error().into());
            }
            Ok(job)
        }
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn protected_identity() -> Result<()> {
        let raw = b"only a test";
        let sealed = dpapi(raw, true)?;
        assert_ne!(sealed.as_slice(), raw);
        assert_eq!(dpapi(&sealed, false)?.as_slice(), raw);
        let mut b = Budget::new(2, 10);
        assert!(b.allow() && b.allow() && !b.allow());
        Ok(())
    }
}
