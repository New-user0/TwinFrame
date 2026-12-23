use crate::net::{GuestListener, Running};
use anyhow::{bail, ensure, Context, Result};
use serde::{Deserialize, Serialize};
use std::{
    io::{BufRead, BufReader, Read},
    process::{Child, Command, Stdio},
    sync::mpsc::{channel, Receiver, Sender},
    thread,
};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum Mode {
    Tailscale,
    Cloudflare,
    Auto,
}
impl Mode {
    pub fn name(self) -> &'static str {
        match self {
            Self::Tailscale => "Tailscale",
            Self::Cloudflare => "Cloudflare",
            Self::Auto => "Auto",
        }
    }
}
fn label(s: &str) -> bool {
    (1..=63).contains(&s.len())
        && !s.starts_with('-')
        && !s.ends_with('-')
        && s.bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
}
fn matches_host(mode: Mode, s: &str) -> bool {
    match mode {
        Mode::Cloudflare => s.strip_suffix(".trycloudflare.com").is_some_and(label),
        Mode::Tailscale => s
            .strip_suffix(".ts.net:8443")
            .is_some_and(|name| name.split('.').count() == 2 && name.split('.').all(label)),
        Mode::Auto => false,
    }
}
pub fn valid_endpoint(s: &str) -> bool {
    matches_host(Mode::Tailscale, s) || matches_host(Mode::Cloudflare, s)
}
fn read_lines(input: impl Read + Send + 'static, tx: Sender<String>) {
    thread::spawn(move || {
        for line in BufReader::new(input).lines().map_while(Result::ok) {
            if tx.send(line).is_err() {
                break;
            }
        }
    });
}

struct Process {
    kind: Mode,
    child: Child,
    _job: crate::guard::Job,
    output: Receiver<String>,
    announced: bool,
    endpoint: Option<String>,
    approval: Option<String>,
    message: String,
}
impl Process {
    fn start(kind: Mode, target: &str) -> Result<Self> {
        let mut cmd =
            match kind {
                Mode::Cloudflare => {
                    let exe = std::env::current_exe()?.with_file_name("cloudflared.exe");
                    let installed =
                        std::path::Path::new(r"C:\Program Files (x86)\cloudflared\cloudflared.exe");
                    let path = if exe.is_file() {
                        exe.as_path()
                    } else {
                        installed
                    };
                    ensure!(
                        path.is_file(),
                        "Install cloudflared or place cloudflared.exe beside Twinframe.exe."
                    );
                    if let Some(home) = std::env::var_os("USERPROFILE") {
                        let dir = std::path::PathBuf::from(home).join(".cloudflared");
                        ensure!(!["config.yml","config.yaml"].iter().any(|p|dir.join(p).exists()),
                        "An existing cloudflared configuration prevents a temporary Quick Tunnel.");
                    }
                    let mut cmd = Command::new(path);
                    cmd.args(["tunnel", "--no-autoupdate", "--url", target]);
                    cmd
                }
                Mode::Tailscale => {
                    let mut cmd = Command::new(r"C:\Program Files\Tailscale\tailscale.exe");
                    cmd.args(["funnel", "--https=8443", target]);
                    cmd
                }
                Mode::Auto => bail!("Choose a single provider"),
            };
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            cmd.creation_flags(0x08000000);
        }
        let _lock = crate::guard::verified_helper(std::path::Path::new(cmd.get_program()), kind)?;
        Self::launch(kind, cmd)
    }
    fn launch(kind: Mode, mut cmd: Command) -> Result<Self> {
        let mut child = cmd
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .context("Cannot start the tunnel helper")?;
        let job = crate::guard::Job::attach(&child)
            .inspect_err(|_| {
                let _ = child.kill();
                let _ = child.wait();
            })
            .context("Could not secure tunnel shutdown")?;
        let (tx, output) = channel();
        read_lines(child.stdout.take().unwrap(), tx.clone());
        read_lines(child.stderr.take().unwrap(), tx);
        Ok(Self {
            kind,
            child,
            _job: job,
            output,
            announced: false,
            endpoint: None,
            approval: None,
            message: "Starting…".into(),
        })
    }
    fn poll(&mut self) -> bool {
        let running = matches!(self.child.try_wait(), Ok(None));
        for line in self.output.try_iter() {
            if line
                .to_ascii_lowercase()
                .contains("available on the internet")
                || (self.kind == Mode::Cloudflare && line.contains("Registered tunnel connection"))
            {
                self.announced = true;
            }
            for word in line.split_whitespace() {
                let Some(domain) = word.strip_prefix("https://") else {
                    continue;
                };
                let endpoint = domain.trim_end_matches('/');
                if matches_host(self.kind, endpoint) {
                    self.endpoint = Some(endpoint.to_owned());
                    self.approval = None;
                } else if self.kind == Mode::Tailscale
                    && (domain.starts_with("login.tailscale.com/")
                        || domain.starts_with("console.tailscale.com/"))
                {
                    self.approval = Some(word.into());
                }
            }
            if self.kind == Mode::Tailscale && !line.trim().is_empty() && !line.contains("https://")
            {
                self.message = line.chars().take(170).collect();
            }
        }
        running
    }
}
impl Drop for Process {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}
pub struct Funnel {
    pub listener: GuestListener,
    children: Vec<Process>,
    pub approval: Option<String>,
    pub routes: Vec<String>,
    pub notices: Vec<String>,
}
impl Funnel {
    fn new(listener: GuestListener) -> Self {
        Self {
            listener,
            children: vec![],
            approval: None,
            routes: vec![],
            notices: vec![],
        }
    }
    pub fn start(host: &Running, mode: Mode) -> Result<Self> {
        let mut f = Self::new(host.guest_listener()?);
        for kind in [Mode::Tailscale, Mode::Cloudflare] {
            if mode != Mode::Auto && mode != kind {
                continue;
            }
            match Process::start(kind, &format!("http://{}", f.listener.addr)) {
                Ok(p) => f.children.push(p),
                Err(e) => f
                    .notices
                    .push(format!("{} unavailable. {e:#}", kind.name())),
            }
        }
        ensure!(!f.children.is_empty(), "{}", f.notices.join(" "));
        Ok(f)
    }
    pub fn poll(&mut self) -> Result<()> {
        ensure!(
            self.listener.online(),
            "Guest access closed. Check the idle timeout in Security."
        );
        self.routes.clear();
        self.approval = None;
        self.children.retain_mut(|p| {
            let running = p.poll();
            if p.approval.is_some() {
                self.approval = p.approval.clone();
            }
            if !running {
                self.notices
                    .push(format!("{} stopped. {}", p.kind.name(), p.message));
            } else if p.announced {
                if let Some(name) = &p.endpoint {
                    self.routes.push(name.clone());
                }
            }
            running
        });
        ensure!(!self.children.is_empty(), "{}", self.notices.join(" "));
        if let Some(first) = self.routes.first() {
            self.listener.routes(first, self.routes.get(1).cloned())?;
        } else if self.listener.endpoint.is_some() {
            bail!("Guest route lost. Restart internet access.")
        }
        Ok(())
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn endpoint_rules() {
        for name in [
            "cinema-2.example.ts.net:8443",
            "three-blue-words.trycloudflare.com",
        ] {
            assert!(valid_endpoint(name))
        }
        for name in [
            "x.ts.net:8443",
            "pc.tail.ts.net:443",
            "user@pc.tail.ts.net:8443",
            "pc.tail.ts.net.attacker.test:8443",
            "pc.tail.ts.net:8443/path",
            "-pc.tail.ts.net:8443",
            "url.trycloudflare.com.evil",
            "a.b.trycloudflare.com",
        ] {
            assert!(!valid_endpoint(name))
        }
    }
    #[test]
    #[cfg(windows)]
    fn foreground_lifecycle() -> Result<()> {
        use std::os::windows::process::CommandExt;
        let mut host = Running::start(
            std::net::Ipv4Addr::LOCALHOST,
            0,
            std::path::Path::new(":memory:"),
        )?;
        let mut f = Funnel::new(host.guest_listener()?);
        let addr = f.listener.addr;
        for (kind,script) in [
            (Mode::Tailscale,"Write-Output 'Available on the internet:'; Write-Output 'https://cinema.my-room.ts.net:8443/'; Start-Sleep -Seconds 10"),
            (Mode::Cloudflare,"Write-Output '| https://guest-edge.trycloudflare.com |'; Write-Output 'INF Registered tunnel connection'; Start-Sleep -Seconds 10")
        ] {
            let mut cmd=Command::new("powershell.exe");
            cmd.creation_flags(0x08000000).args(["-NoProfile","-Command",script]);
            f.children.push(Process::launch(kind,cmd)?);
        }
        for _ in 0..120 {
            f.poll()?;
            if f.routes.len() == 2 {
                break;
            }
            thread::sleep(std::time::Duration::from_millis(40));
        }
        assert_eq!(
            f.routes,
            ["cinema.my-room.ts.net:8443", "guest-edge.trycloudflare.com"]
        );
        f.children[0].child.kill()?;
        f.children[0].child.wait()?;
        f.poll()?;
        assert_eq!(f.routes, ["guest-edge.trycloudflare.com"]);
        drop(f);
        thread::sleep(std::time::Duration::from_millis(100));
        let _released = std::net::TcpListener::bind(addr)?;
        host.shutdown()
    }
}
