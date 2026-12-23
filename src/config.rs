use crate::{
    net::{allowed, Running},
    storage::{self, wall},
};
use anyhow::{ensure, Context, Result};
use serde::{Deserialize, Serialize};
use std::{
    fs,
    io::Write,
    net::{IpAddr, Ipv4Addr},
    path::{Path, PathBuf},
};
#[derive(Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct Config {
    pub idle_minutes: u32,
    pub mode: crate::funnel::Mode,
    pub host: Ipv4Addr,
    pub port: u16,
    pub ffmpeg: String,
}
impl Default for Config {
    fn default() -> Self {
        Self {
            idle_minutes: 10,
            mode: crate::funnel::Mode::Tailscale,
            host: Ipv4Addr::LOCALHOST,
            port: 4288,
            ffmpeg: "ffmpeg".into(),
        }
    }
}
pub fn home() -> Result<PathBuf> {
    let path = match std::env::var_os("REELROOM_HOME") {
        Some(v) => v.into(),
        None => std::env::current_exe()?.parent().unwrap().join("data"),
    };
    fs::create_dir_all(&path).context("Place Twinframe in a writable folder")?;
    Ok(path)
}
pub fn addresses() -> Vec<(Ipv4Addr, String)> {
    let mut addrs = vec![(Ipv4Addr::LOCALHOST, "This PC only".to_owned())];
    for interface in if_addrs::get_if_addrs().unwrap_or_default() {
        let IpAddr::V4(ip) = interface.ip() else {
            continue;
        };
        if allowed(ip) && !addrs.iter().any(|(a, _)| *a == ip) {
            let name = if interface.name.to_lowercase().contains("tailscale") {
                "Tailscale"
            } else if ip.octets()[0] == 100 {
                "Private VPN"
            } else {
                "Local network"
            };
            addrs.push((ip, name.into()));
        }
    }
    // Windows can report interface GUIDs instead of adapter labels. Only trust
    // the local CLI address if it belongs to a live interface on this computer.
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        let cli = Path::new(r"C:\Program Files\Tailscale\tailscale.exe");
        if let Ok(_lock) = crate::guard::verified_helper(cli, crate::funnel::Mode::Tailscale) {
            if let Ok(out) = std::process::Command::new(cli)
                .args(["ip", "-4"])
                .creation_flags(0x08000000)
                .output()
            {
                if let Ok(ip) = String::from_utf8_lossy(&out.stdout)
                    .trim()
                    .parse::<Ipv4Addr>()
                {
                    if let Some((_, label)) = addrs.iter_mut().find(|(a, _)| *a == ip) {
                        *label = "Tailscale".into()
                    }
                }
            }
        }
    }
    addrs
}
impl Config {
    pub fn load(dir: &Path) -> Result<Self> {
        let path = dir.join("reelroom.json");
        if !path.exists() {
            return Ok(Self::default());
        }
        let input: serde_json::Value =
            serde_json::from_slice(&fs::read(path)?).context("Invalid data/reelroom.json")?;
        let legacy = input.get("idle_minutes").is_none();
        let mut cfg: Self = serde_json::from_value(input)?;
        cfg.idle_minutes = cfg.idle_minutes.clamp(1, 120);
        if legacy && cfg.port != 0 {
            cfg.host = Ipv4Addr::LOCALHOST;
        }
        Ok(cfg)
    }
    pub fn save(&self, dir: &Path) -> Result<()> {
        ensure!(
            allowed(self.host) && self.port > 0,
            "Choose a private IP and port 1–65535"
        );
        let temp = dir.join("reelroom.json.tmp");
        let mut f = fs::File::create(&temp)?;
        f.write_all(&serde_json::to_vec_pretty(self)?)?;
        f.sync_all()?;
        drop(f);
        fs::rename(temp, dir.join("reelroom.json"))?;
        Ok(())
    }
    pub fn run(&self, dir: &Path) -> Result<Running> {
        Running::start(self.host, self.port, &dir.join("watchparty.db"))
    }
}
pub fn lock(dir: &Path) -> Result<fs::File> {
    let lock = fs::File::options()
        .write(true)
        .create(true)
        .truncate(false)
        .open(dir.join("host.lock"))?;
    lock.try_lock()
        .context("A host is already using this data folder. Close it before continuing.")?;
    Ok(lock)
}
pub fn cli(args: &[String]) -> Result<()> {
    let dir = home()?;
    let _lock = lock(&dir)?;
    let cfg = Config::load(&dir)?;
    let db = dir.join("watchparty.db");
    match args[0].as_str() {
        "backup" => {
            return storage::snapshot(
                &storage::database(&db)?,
                Path::new(args.get(1).context("Specify backup destination")?),
            )
        }
        "restore" => {
            return storage::restore(
                &dir,
                Path::new(args.get(1).context("Specify backup source")?),
            )
        }
        "convert" => {
            ensure!(
                args.len() == 3 && args[2].to_ascii_lowercase().ends_with(".mp4"),
                "Use convert input output.mp4"
            );
            ensure!(
                std::process::Command::new(cfg.ffmpeg)
                    .args([
                        "-n",
                        "-protocol_whitelist",
                        "file,pipe",
                        "-i",
                        &args[1],
                        "-c:v",
                        "libx264",
                        "-c:a",
                        "aac",
                        "-movflags",
                        "+faststart",
                        &args[2]
                    ])
                    .status()?
                    .success(),
                "Conversion failed"
            );
            return Ok(());
        }
        "--serve" => (),
        _ => anyhow::bail!("Use --serve, backup, restore or convert"),
    }
    if cfg.port != 0 {
        cfg.save(&dir)?;
    }
    let mut host = cfg.run(&dir)?;
    let pair = || {
        println!(
            "Private host pairing code (one use, expires in 5 minutes)\n{}",
            host.pairing()
        );
        let _ = std::io::stdout().flush();
    };
    pair();
    let mut guest = None;
    for line in std::io::stdin().lines() {
        match line?.trim() {
            "quit" => break,
            "pair" => pair(),
            "security" => {
                println!("{}", host.hub.lock().unwrap().dashboard()?);
                std::io::stdout().flush()?;
            }
            "signout" => {
                host.hub.lock().unwrap().signout_all()?;
            }
            "emergency" => {
                guest.take();
                host.hub.lock().unwrap().signout_all()?;
                break;
            }
            cmd if cmd.starts_with("approve ") || cmd.starts_with("deny ") => {
                let (verb, id) = cmd.split_once(' ').unwrap();
                let _ = host.hub.lock().unwrap().decide(id, verb == "approve");
            }
            cmd if cmd.starts_with("guest ") && guest.is_none() => {
                let mut listener = host.guest_listener()?;
                listener.set_idle(cfg.idle_minutes);
                let mut routes = cmd[6..].split_whitespace();
                listener.activate(routes.next().context("Missing guest route")?)?;
                if let Some(second) = routes.next() {
                    let first = listener.endpoint.clone().unwrap();
                    listener.routes(&first, Some(second.into()))?;
                }
                println!("Guest listener {}", listener.addr);
                std::io::stdout().flush()?;
                guest = Some(listener);
            }
            "guest-off" => {
                guest.take();
            }
            "backup" => host.backup(&dir.join(format!("snapshot-{}.db", wall())))?,
            _ => (),
        }
    }
    drop(guest);
    host.shutdown()
}
