use crate::{
    config::{self, Config},
    funnel::{Funnel, Mode},
    net::Running,
    storage,
};
use anyhow::{ensure, Context, Result};
use eframe::egui::{self, *};
use std::{
    fs,
    io::{Read, Write},
    net::{Ipv4Addr, TcpStream},
    path::{Path, PathBuf},
    process::Command,
    time::Duration,
};
const BG: Color32 = Color32::from_rgb(246, 244, 237);
const NAV: Color32 = Color32::from_rgb(18, 32, 39);
const PANEL: Color32 = Color32::from_rgb(255, 254, 249);
const BORDER: Color32 = Color32::from_rgb(214, 218, 212);
const INK: Color32 = NAV;
const DIM: Color32 = Color32::from_rgb(83, 101, 106);
const ACCENT: Color32 = Color32::from_rgb(255, 202, 92);
const GOOD: Color32 = Color32::from_rgb(0, 112, 91);
const BAD: Color32 = Color32::from_rgb(177, 49, 32);
fn eyebrow(ui: &mut Ui, text: &str) {
    ui.label(RichText::new(text).monospace().size(12.).color(GOOD));
}
fn title_font(ui: &Ui, text: &str, size: f32) -> RichText {
    let family = if ui
        .ctx()
        .data(|d| d.get_temp::<bool>(Id::new("serif")))
        .unwrap_or_default()
    {
        FontFamily::Name("title".into())
    } else {
        FontFamily::Proportional
    };
    RichText::new(text)
        .font(FontId::new(size, family))
        .color(INK)
}
fn card(ui: &mut Ui, add: impl FnOnce(&mut Ui)) {
    Frame::new()
        .fill(PANEL)
        .stroke(Stroke::new(1_f32, BORDER))
        .inner_margin(20)
        .corner_radius(8)
        .show(ui, |ui| {
            ui.set_width(ui.available_width());
            add(ui);
        });
}
fn head(ui: &mut Ui, title: &str) {
    ui.label(RichText::new(title).size(20.).strong().color(INK));
}
fn sub(ui: &mut Ui, text: impl Into<String>) {
    ui.label(RichText::new(text.into()).color(DIM).size(14.));
}
fn action(ui: &mut Ui, text: &str, primary: bool) -> bool {
    let mut btn = Button::new(RichText::new(text).size(14.).strong().color(INK))
        .corner_radius(9)
        .min_size(vec2(0., 36.));
    if primary {
        btn = btn.fill(ACCENT).stroke(Stroke::NONE)
    }
    ui.add(btn)
        .on_hover_cursor(CursorIcon::PointingHand)
        .clicked()
}
fn logo(ui: &mut Ui) {
    let (rect, _) = ui.allocate_exact_size(vec2(36., 36.), Sense::hover());
    let p = ui.painter();
    p.rect_filled(rect, 10, ACCENT);
    let v = |x, y| rect.min + vec2(x, y);
    p.rect_stroke(
        Rect::from_min_size(v(5., 6.), vec2(18., 15.)),
        3,
        Stroke::new(2_f32, INK),
        StrokeKind::Inside,
    );
    p.rect_filled(Rect::from_min_size(v(12., 13.), vec2(19., 16.)), 2, INK);
    p.add(Shape::convex_polygon(
        vec![v(19., 17.), v(25., 21.), v(19., 25.)],
        ACCENT,
        Stroke::NONE,
    ));
}
fn open(path: &Path) -> Result<()> {
    ensure!(path.exists(), "Folder not found");
    Command::new("explorer.exe").arg(path).spawn()?;
    Ok(())
}
fn health(host: &Running) -> Result<()> {
    let mut stream = TcpStream::connect_timeout(&host.addr, Duration::from_secs(1))?;
    stream.set_read_timeout(Some(Duration::from_secs(2)))?;
    write!(
        stream,
        "GET /status HTTP/1.1\r\nHost: {}\r\nConnection: close\r\n\r\n",
        host.addr
    )?;
    let mut answer = String::new();
    stream.take(16384).read_to_string(&mut answer)?;
    ensure!(
        answer.contains("\"service\":\"Twinframe\""),
        "The host did not answer the check"
    );
    Ok(())
}
struct Desktop {
    dir: PathBuf,
    cfg: Config,
    networks: Vec<(Ipv4Addr, String)>,
    tray: Option<crate::tray::Tray>,
    window: Option<crate::tray::Studio>,
    browser: String,
    page: usize,
    running: Option<Running>,
    funnel: Option<Funnel>,
    approval: Option<String>,
    code: Option<(String, i64)>,
    notice: String,
    error: bool,
    _lock: fs::File,
}
impl Desktop {
    fn new(dir: PathBuf) -> Result<Self> {
        let lock = config::lock(&dir)?;
        let cfg = Config::load(&dir)?;
        let networks = config::addresses();
        Ok(Self {
            cfg,
            dir,
            _lock: lock,
            networks,
            tray: None,
            window: None,
            browser: String::new(),
            page: 0,
            running: None,
            funnel: None,
            approval: None,
            code: None,
            notice: String::new(),
            error: false,
        })
    }
    fn report(&mut self, r: Result<()>, message: &str) {
        self.error = r.is_err();
        self.notice = match r {
            Ok(()) => message.into(),
            Err(e) => format!("{e:#}"),
        }
    }
    fn refresh(&mut self) {
        self.networks = config::addresses();
        if let Some((ip, _)) = self.networks.iter().find(|(_, n)| n == "Tailscale") {
            self.cfg.host = *ip;
            self.report(Ok(()), "Tailscale detected and selected.")
        } else {
            self.report(
                Ok(()),
                "Tailscale is offline or unavailable. Sign in to Tailscale and check again.",
            )
        }
    }
    fn start(&mut self) -> Result<()> {
        ensure!(self.running.is_none(), "Already hosting");
        ensure!(self.cfg.port > 0, "Choose a nonzero port");
        let host = self.cfg.run(&self.dir)?;
        health(&host).context("Checking the local listener")?;
        self.cfg.save(&self.dir)?;
        self.running = Some(host);
        self.code = None;
        Ok(())
    }
    fn stop(&mut self) -> Result<()> {
        self.funnel = None;
        self.approval = None;
        self.code = None;
        if let Some(mut h) = self.running.take() {
            h.shutdown()?;
        }
        Ok(())
    }
    fn backup(&self) -> Result<PathBuf> {
        let path = self.dir.join(format!("snapshot-{}.db", storage::wall()));
        if let Some(host) = &self.running {
            host.backup(&path)?
        } else {
            storage::snapshot(&storage::database(&self.dir.join("watchparty.db"))?, &path)?
        }
        Ok(path)
    }
    fn network_name(&self) -> String {
        self.networks
            .iter()
            .find(|(ip, _)| *ip == self.cfg.host)
            .map(|(_, n)| n.clone())
            .unwrap_or("Saved network • offline".into())
    }
    fn navigation(&mut self, ctx: &egui::Context) {
        TopBottomPanel::top("bar")
            .exact_height(72.)
            .frame(
                Frame::new()
                    .fill(NAV)
                    .inner_margin(Margin::symmetric(30, 15)),
            )
            .show(ctx, |ui| {
                ui.horizontal_centered(|ui| {
                    logo(ui);
                    ui.label(RichText::new("Twinframe").size(23.).strong().color(BG));
                    ui.add_space(10.);
                    for (i, title) in ["Studio", "Connection", "Storage", "Guide", "Security"]
                        .iter()
                        .enumerate()
                    {
                        let active = self.page == i;
                        let b = Button::new(RichText::new(*title).size(15.).color(if active {
                            ACCENT
                        } else {
                            Color32::from_gray(215)
                        }))
                        .min_size(vec2(58., 36.))
                        .fill(if active {
                            Color32::from_rgb(47, 64, 70)
                        } else {
                            NAV
                        })
                        .stroke(Stroke::NONE)
                        .corner_radius(5);
                        if ui
                            .add(b)
                            .on_hover_cursor(CursorIcon::PointingHand)
                            .clicked()
                        {
                            self.page = i;
                            self.notice.clear()
                        }
                    }
                    ui.with_layout(Layout::right_to_left(Align::Center), |ui| {
                        if ui.button("Tray")
                            .on_hover_text("Hide Studio. Click the tray icon or open Twinframe.exe again to return.")
                            .clicked()
                        {
                            self.hide_to_tray(ctx);
                        }
                        if self.running.is_some() {
                            if ui.add(Button::new(RichText::new("Stop all").color(Color32::WHITE).strong()).fill(BAD).min_size(vec2(72.,34.))).on_hover_text("Emergency shutdown. Disconnect everyone, forget all devices and stop both listeners and tunnels.").clicked(){
                                self.emergency();
                            }
                            return;
                        }
                        ui.label(
                            RichText::new(concat!("HOST   /   ", env!("CARGO_PKG_VERSION")))
                                .monospace()
                                .size(12.)
                                .color(Color32::from_gray(193)),
                        );
                    });
                });
            });
    }
    fn hide_to_tray(&mut self, ctx: &egui::Context) {
        if let Some(window) = &self.window {
            if self.tray.is_none() {
                self.tray = crate::tray::Tray::start(ctx.clone(), window);
            }
            if self.tray.is_some() {
                window.hide();
                return;
            }
        }
        self.report(
            Err(anyhow::anyhow!(
                "Windows could not create a tray icon. Studio will stay open."
            )),
            "",
        );
    }
    fn connection(&mut self, ui: &mut Ui) {
        let name = self.network_name();
        ui.add_enabled_ui(self.running.is_none(), |ui| {
            ui.horizontal_wrapped(|ui| {
                ComboBox::from_id_salt("adapter")
                    .width(268.)
                    .selected_text(format!("{}   ·   {}", name, self.cfg.host))
                    .show_ui(ui, |ui| {
                        for (addr, label) in &self.networks {
                            ui.selectable_value(
                                &mut self.cfg.host,
                                *addr,
                                format!("{label}    {addr}"),
                            );
                        }
                    });
                if action(ui, "Detect network", false) {
                    self.refresh()
                }
            });
        });
    }
    fn host(&mut self, ui: &mut Ui) {
        let running = self.running.is_some();
        let people = self
            .running
            .as_ref()
            .and_then(|h| h.hub.try_lock().ok().map(|hub| hub.people()))
            .unwrap_or_default();
        ui.columns(2, |cols| {
            let ui = &mut cols[0];
            ui.horizontal(|ui| {
                if running {
                    let (r, _) = ui.allocate_exact_size(vec2(12., 12.), Sense::hover());
                    ui.painter().circle_filled(r.center(), 6., GOOD);
                }
                ui.label(title_font(
                    ui,
                    if running {
                        "Host is online"
                    } else {
                        "Start a watch party"
                    },
                    34.,
                ));
            });
            sub(
                ui,
                format!(
                    "{}    /    {}:{}",
                    self.network_name(),
                    self.cfg.host,
                    self.cfg.port
                ),
            );
            let ui = &mut cols[1];
            ui.add_space(9.);
            ui.allocate_ui_with_layout(
                vec2(ui.available_width(), 42.),
                Layout::right_to_left(Align::Center),
                |ui| {
                    if running {
                        if action(ui, "Stop host", false) {
                            let r = self.stop();
                            self.report(r, "Host stopped. History saved.")
                        }
                        if action(ui, "Check listener", false) {
                            if let Some(h) = &self.running {
                                self.report(health(h), "Private listener is online.")
                            }
                        }
                    } else if action(ui, "Start host", true) {
                        let r = self.start();
                        self.report(r, "")
                    }
                    if action(ui, "Edit connection", false) {
                        self.page = 1;
                        self.notice.clear()
                    }
                },
            );
        });
        ui.add_space(16.);
        ui.columns(2,|cols|{
            card(&mut cols[0],|ui|{
                ui.set_min_height(182.);
                eyebrow(ui,"01   /   YOUR BROWSER");
                head(ui,"Pair the extension");
                sub(ui,"Paste the private code in your browser. Match the code in Security and approve your device.");
                ui.add_space(4.);
                ui.horizontal_wrapped(|ui|{
                    ui.add_enabled_ui(self.running.is_some(),|ui|{
                        if action(ui,"Copy private code",true){
                            if let Some(h)=&self.running{
                                let code=h.pairing();
                                ui.ctx().copy_text(code.clone());
                                self.code=Some((code,storage::wall()+300000));
                                self.notice.clear()
                            }
                        }
                    });
                    if action(ui,"Extension folder",false){
                        let path=std::env::current_exe().ok().and_then(|p|p.parent().map(|v|v.join("Extension")))
                            .filter(|p|p.join("manifest.json").exists()).unwrap_or_else(||PathBuf::from("dist"));
                        self.report(path.canonicalize().map_err(Into::into).and_then(|p|open(&p)),"Select this folder with Load unpacked in your browser.");
                    }
                });
                if let Some((_,until))=&self.code {
                    let s=(until-storage::wall())/1000;
                    if s>0 {ui.colored_label(GOOD,format!("Copied   ·   Valid for {:02}:{:02}",s/60,s%60));}
                    else {self.code=None;}
                }else if people.is_empty(){sub(ui,"Already paired? Open the Twinframe sidebar.")}
                else {sub(ui,"Saved devices reconnect automatically.")}
            });
            card(&mut cols[1],|ui|{
                ui.set_min_height(182.);
                self.guests(ui);
            });
        });
        ui.add_space(16.);
        ui.horizontal(|ui| {
            head(ui, &format!("Connected viewers  ({})", people.len()));
            ui.with_layout(Layout::right_to_left(Align::Center), |ui| {
                sub(ui, "Drift is measured against the room clock.");
            });
        });
        ui.separator();
        let line = |ui: &mut Ui, fields: [String; 6], header: bool, color: Color32| {
            let width = ui.available_width();
            ui.horizontal(|ui| {
                ui.spacing_mut().item_spacing.x = 0.;
                for (i, (field, frac)) in fields
                    .into_iter()
                    .zip([0.235, 0.16, 0.155, 0.135, 0.13, 0.185])
                    .enumerate()
                {
                    let text = RichText::new(&field)
                        .size(if header { 12. } else { 15. })
                        .color(if header {
                            DIM
                        } else if i == 2 {
                            color
                        } else {
                            INK
                        });
                    ui.allocate_ui_with_layout(
                        vec2(width * frac, if header { 20. } else { 32. }),
                        Layout::left_to_right(Align::Center),
                        |cell| {
                            cell.set_width(width * frac);
                            cell.add(Label::new(text).truncate()).on_hover_text(field);
                        },
                    );
                }
            });
        };
        line(
            ui,
            ["VIEWER", "ROUTE", "QUALITY", "PING", "JITTER", "DRIFT"].map(String::from),
            true,
            INK,
        );
        if people.is_empty() {
            ui.add_space(6.);
            ui.separator();
            ui.add_space(5.);
            sub(ui,"Waiting for your browser. Connected viewers and their sync readings will appear here.");
        }
        for v in people {
            let grade = ["Measuring", "Weak", "Fair", "Good"][v.quality as usize];
            let color = [DIM, BAD, Color32::from_rgb(144, 91, 22), GOOD][v.quality as usize];
            let ms = |n: Option<u64>| n.map_or_else(|| "—".into(), |x| format!("{x} ms"));
            let drift = v
                .drift
                .map_or_else(|| v.status.clone(), |x| format!("{x:+} ms"));
            line(
                ui,
                [
                    v.name,
                    v.route,
                    grade.into(),
                    ms(v.latency),
                    ms(v.jitter),
                    drift,
                ],
                false,
                color,
            );
            ui.separator();
        }
    }
    fn guests(&mut self, ui: &mut Ui) {
        eyebrow(ui, "02   /   INTERNET GUESTS");
        head(
            ui,
            if self.funnel.as_ref().is_some_and(|f| !f.routes.is_empty()) {
                "Guest access on"
            } else {
                "Invite over the internet"
            },
        );
        let mut mode = self.cfg.mode;
        ui.add_enabled_ui(self.funnel.is_none(), |ui| {
            ui.horizontal_wrapped(|ui| {
                for opt in [Mode::Tailscale, Mode::Cloudflare, Mode::Auto] {
                    ui.selectable_value(&mut mode, opt, opt.name());
                }
            });
        });
        if mode != self.cfg.mode {
            self.cfg.mode = mode;
            self.report(self.cfg.save(&self.dir), "");
        }
        if let Some(f) = &self.funnel {
            for msg in &f.notices {
                ui.colored_label(BAD, msg);
            }
            for route in &f.routes {
                ui.colored_label(GOOD, route);
            }
            if f.routes.is_empty() {
                sub(ui, "Connecting… Check for an approval link below.")
            } else if mode == Mode::Auto && f.routes.len() == 1 {
                sub(ui, "One route ready. Auto compares both when available.")
            } else {
                sub(ui, "Click Invite in the sidebar to copy a guest link.")
            }
            if action(ui, "Stop internet access", false) {
                self.funnel = None;
                self.approval = None;
                self.report(
                    Ok(()),
                    "Guest access closed. Private host is still running.",
                );
            }
        } else {
            sub(
                ui,
                match mode {
                    Mode::Tailscale => {
                        "Use your Tailscale Funnel address. Guests only need the extension."
                    }
                    Mode::Cloudflare => {
                        "Temporary Quick Tunnel. Send a fresh link each time you start it."
                    }
                    Mode::Auto => "Open both routes. Each guest measures both before connecting.",
                },
            );
            ui.add_enabled_ui(self.running.is_some(),|ui|{
                if action(ui,"Enable internet guests",false){
                    let detail=match mode {
                        Mode::Tailscale=>"Tailscale Funnel publishes your device name and may list it in certificate logs.",
                        Mode::Cloudflare=>"Cloudflare sees connection metadata. Room traffic is encrypted to this PC. The address changes on restart.",
                        Mode::Auto=>"Both endpoints will be public. Tailscale publishes your device name. Cloudflare sees connection metadata. Room traffic is encrypted to this PC."
                    };
                    let answer=rfd::MessageDialog::new().set_title(format!("Start {} guest access?",mode.name()))
                        .set_description(format!("{detail}\n\nGuest status and join instructions will be public. Your room requires an invitation or paired device. Video files and host pairing remain private."))
                        .set_buttons(rfd::MessageButtons::YesNo).show();
                    if answer==rfd::MessageDialogResult::Yes {
                        if let Some(host)=&self.running{
                            self.approval=None;
                            let result=Funnel::start(host,mode).map(|f|{f.listener.set_idle(self.cfg.idle_minutes);self.funnel=Some(f)});
                            self.report(result,"");
                        }
                    }
                }
            });
        }
        if let Some(link) = &self.approval {
            ui.hyperlink_to("Review Funnel settings in Tailscale", link);
        }
    }
    fn settings(&mut self, ui: &mut Ui) {
        card(ui, |ui| {
            head(ui, "Private listener");
            sub(ui,"Use This PC only for your browser. Choose another address for private network access. Stop hosting before changing the address.");
            self.connection(ui);
            ui.add_enabled_ui(self.running.is_none(), |ui| {
                ui.horizontal(|ui| {
                    ui.label("TCP port");
                    ui.add(DragValue::new(&mut self.cfg.port).range(1..=65535));
                    if action(ui, "Save settings", true) {
                        self.report(self.cfg.save(&self.dir), "Saved.")
                    }
                });
            });
            if let Some(host) = &self.running {
                if action(ui, "Copy local status URL", false) {
                    ui.ctx().copy_text(format!("http://{}/status", host.addr));
                }
            }
        });
        card(ui, |ui| {
            head(ui, "Internet access");
            sub(ui,"Tailscale keeps a stable hostname. Cloudflare Quick Tunnels use a temporary hostname. Auto opens both and compares warmed round trips and jitter from each guest at join time.");
            sub(ui,"Your guest only installs Twinframe. Keep this app open. No router port forwarding is needed.");
            ui.horizontal_wrapped(|ui|{
                ui.hyperlink_to("Tailscale Funnel","https://tailscale.com/docs/features/tailscale-funnel");
                ui.hyperlink_to("Cloudflare for Windows","https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/downloads/");
            });
            sub(ui,"For Cloudflare, place cloudflared.exe beside Twinframe.exe or install it in the default location.");
        });
    }
    fn storage(&mut self, ui: &mut Ui) {
        card(ui, |ui| {
            head(ui, "Watch history and chat");
            sub(ui, format!("{}", self.dir.display()));
            ui.horizontal_wrapped(|ui| {
                if action(ui, "Back up now", true) {
                    let result = self.backup();
                    let info = result.as_ref().map(|p|format!("Saved {}",p.display())).unwrap_or_default();
                    self.report(result.map(|_|()), &info);
                }
                if action(ui, "Open data folder", false) {
                    self.report(open(&self.dir), "")
                }
                ui.add_enabled_ui(self.running.is_none(), |ui| {
                    if !action(ui, "Restore backup", false) {return;}
                    let Some(path) = rfd::FileDialog::new()
                        .set_directory(&self.dir).add_filter("SQLite", &["db"]).pick_file()
                        else {return;};
                    let answer = rfd::MessageDialog::new()
                        .set_title("Restore Twinframe")
                        .set_description(format!("Replace your history with {}? A copy of the current database will be saved first.",path.display()))
                        .set_buttons(rfd::MessageButtons::YesNo).show();
                    if answer == rfd::MessageDialogResult::Yes {
                        self.report(storage::restore(&self.dir,&path),"Database restored. Pair all devices again.")
                    }
                });
            });
            sub(
                ui,
                "Stop hosting before restoring. Backups include private device records.",
            );
        });
        ui.add_space(8.);
        card(ui, |ui| {
            head(ui, "Local videos");
            sub(ui,"Choose individual videos in the extension under Local. This host cannot share folders or serve video files. Each viewer opens their own copy.");
        });
    }
    fn emergency(&mut self) {
        self.funnel = None;
        let revoke = self.running.as_ref().map_or(Ok(()), |h| {
            h.hub
                .lock()
                .map_err(|_| anyhow::anyhow!("Could not clear device trust"))?
                .signout_all()
        });
        let stopped = self.stop();
        self.report(
            stopped.and(revoke),
            "Stopped hosting and internet access. All devices need a new pairing.",
        );
    }
    fn security(&mut self, ui: &mut Ui) {
        if let Some(h) = &self.running {
            let hub = h.hub.clone();
            ui.collapsing("Additional browser installations",|ui|{
          sub(ui,"For browsers with a different extension ID. Verify the full Twinframe extension origin with the viewer before adding it for this host session. Device approval is still required.");
          ui.text_edit_singleline(&mut self.browser);
          if ui.add_enabled(crate::net::extension_origin(self.browser.trim()),Button::new("Allow this installation")).clicked(){
            hub.lock().unwrap().browser_origins.insert(self.browser.trim().to_owned());self.browser.clear();
          }
          let mut state=hub.lock().unwrap();
          for addr in state.browser_origins.clone(){ui.horizontal_wrapped(|ui|{ui.monospace(&addr);if ui.button("Remove").clicked(){state.browser_origins.remove(&addr);}});}
        });
        }
        if let Some(h) = &self.running {
            let hub = h.hub.clone();
            let snapshot = hub.lock().unwrap().dashboard();
            match snapshot {
                Ok(data) => {
                    let items = |key: &str| data[key].as_array().unwrap().iter();
                    card(ui, |ui| {
                        head(ui, "Pairing requests");
                        sub(ui,"Compare all eight characters with your friend by voice or private message. Deny unexpected requests.");
                        if items("pending").len() == 0 {
                            eyebrow(ui, "NO REQUESTS WAITING");
                        }
                        for p in items("pending") {
                            let id = p["id"].as_str().unwrap();
                            ui.horizontal_wrapped(|ui| {
                                ui.label(RichText::new(&id[..8]).monospace().size(20.).strong());
                                ui.label(format!(
                                    "{}   /   {}   ·   {} s",
                                    p["name"].as_str().unwrap(),
                                    p["role"].as_str().unwrap(),
                                    p["seconds"]
                                ));
                                if action(ui, "Approve", true) {
                                    self.report(
                                        hub.lock().unwrap().decide(id, true),
                                        "Device approved.",
                                    );
                                    self.code = None;
                                }
                                if action(ui, "Deny", false) {
                                    self.report(
                                        hub.lock().unwrap().decide(id, false),
                                        "Request denied and code cancelled.",
                                    );
                                    self.code = None;
                                }
                            });
                        }
                    });
                    ui.add_space(10.);
                    card(ui, |ui| {
                        head(ui, "Invitations");
                        if items("invites").len() == 0 {
                            sub(ui, "No unused codes.")
                        }
                        for p in items("invites") {
                            let id = p["id"].as_str().unwrap();
                            ui.horizontal_wrapped(|ui| {
                                ui.label(format!(
                                    "{}   /   {}   ·   {} s",
                                    p["kind"].as_str().unwrap(),
                                    id,
                                    p["seconds"]
                                ));
                                if action(ui, "Revoke", false) {
                                    hub.lock().unwrap().invalidate(id);
                                    self.code = None;
                                }
                            });
                        }
                        if items("invites").len() > 1 && action(ui, "Revoke all codes", false) {
                            hub.lock().unwrap().revoke_all_invites();
                            self.code = None;
                        }
                    });
                    ui.add_space(10.);
                    card(ui, |ui| {
                        head(ui, "Active sessions");
                        if items("sessions").len() == 0 {
                            sub(ui, "No browsers connected.")
                        }
                        for p in items("sessions") {
                            let id = p["device"].as_str().unwrap();
                            ui.horizontal_wrapped(|ui| {
                                ui.label(format!(
                                    "{}   ·   {}   /   {}   ·   {} min left",
                                    p["name"].as_str().unwrap(),
                                    &id[..8],
                                    p["route"].as_str().unwrap_or("Private"),
                                    p["seconds"].as_i64().unwrap() / 60
                                ));
                                if action(ui, "Sign out", false) {
                                    self.report(
                                        hub.lock().unwrap().revoke_device(id, false),
                                        "Device signed out.",
                                    );
                                }
                            });
                        }
                        ui.separator();
                        head(ui, "Trusted devices");
                        sub(ui,"Removing a device requires pairing again. Blocking also prevents that browser key from pairing.");
                        for p in items("devices") {
                            let id = p["id"].as_str().unwrap();
                            ui.horizontal_wrapped(|ui| {
                                let role = if p["admin"] == 1 { "Host" } else { "Guest" };
                                ui.label(format!(
                                    "{}   ·   {}   /   {role}   ·   {} h left",
                                    p["label"].as_str().unwrap_or("Browser"),
                                    &id[..8],
                                    (p["until_ms"].as_i64().unwrap() - storage::wall()).max(0)
                                        / 3600000
                                ));
                                for (label, block) in [("Remove", false), ("Block", true)] {
                                    if action(ui, label, false) {
                                        self.report(
                                            hub.lock().unwrap().revoke_device(id, block),
                                            "Device disconnected.",
                                        );
                                    }
                                }
                            });
                        }
                        if items("devices").len() > 0 && action(ui, "Sign out everywhere", false) {
                            self.report(
                                hub.lock().unwrap().signout_all(),
                                "Devices and codes cleared.",
                            );
                            self.code = None;
                        }
                        if items("blocked").len() > 0 {
                            ui.separator();
                            head(ui, "Blocked devices");
                        }
                        for p in items("blocked") {
                            let id = p["id"].as_str().unwrap();
                            ui.horizontal_wrapped(|ui| {
                                ui.label(format!(
                                    "{}   ·   {}",
                                    p["label"].as_str().unwrap_or("Browser"),
                                    &id[..8]
                                ));
                                if action(ui, "Unblock", false) {
                                    self.report(
                                        hub.lock().unwrap().unblock(id),
                                        "Unblocked. A fresh invitation is required.",
                                    );
                                }
                            });
                        }
                    });
                    ui.add_space(10.);
                }
                Err(e) => {
                    ui.colored_label(BAD, e.to_string());
                }
            }
        } else {
            sub(
                ui,
                "Start the host to manage devices, invitations and local activity.",
            );
        }
        card(ui, |ui| {
            head(ui, "Internet access");
            sub(
                ui,
                "Close guest tunnels automatically when no internet guest is connected.",
            );
            ui.horizontal_wrapped(|ui| {
                ui.add(
                    DragValue::new(&mut self.cfg.idle_minutes)
                        .range(1..=120)
                        .suffix(" min"),
                );
                if action(ui, "Save timeout", false) {
                    if let Some(f) = &self.funnel {
                        f.listener.set_idle(self.cfg.idle_minutes);
                    }
                    self.report(self.cfg.save(&self.dir), "Idle timeout saved.");
                }
            });
        });
        if let Some(h) = &self.running {
            ui.add_space(10.);
            card(ui, |ui| {
                head(ui, "Local activity");
                if let Ok(data) = h.hub.lock().unwrap().dashboard() {
                    for p in data["events"].as_array().unwrap() {
                        let seconds = (storage::wall() - p["at"].as_i64().unwrap()).max(0) / 1000;
                        sub(
                            ui,
                            format!(
                                "{}m {:02}s ago   /   {}",
                                seconds / 60,
                                seconds % 60,
                                p["event"].as_str().unwrap()
                            ),
                        );
                    }
                }
            });
        }
    }
    fn guide(&mut self, ui: &mut Ui) {
        for (num,title,text) in [
            ("01","Install Twinframe","Open edge://extensions or chrome://extensions, enable Developer mode and select Load unpacked. Select the Extension folder on your PC. Your friend uses the extracted Twinframe-Extension.zip."),
            ("02","Pair your browser","Start the host, copy your private code and paste it into Twinframe. Choose a display name and confirm the match in Security. Create a room or return to a saved one."),
            ("03","Send an invitation","Enable internet guests in Studio. When ready, click Invite in the browser to copy a link. Each link is good for one person for 5 minutes. Compare the guest’s code in Security before approving."),
            ("04","Watch together","Paste the invitation into Twinframe. Both open the same episode and select the site in the extension. The leader clicks Sync this tab first. When both are ready, use the room play button. Drift shows how far ahead (+) or behind (-) a player is.")
        ]{
            ui.horizontal(|ui|{eyebrow(ui,num);head(ui,title);});sub(ui,text);ui.add_space(7.);ui.separator();
        }
    }
    fn draw(&mut self, ctx: &egui::Context) {
        ctx.request_repaint_after(Duration::from_millis(500));
        if let Some(f) = &mut self.funnel {
            let result = f.poll();
            self.approval = f.approval.clone();
            if result.is_err() {
                self.funnel = None;
                self.report(result, "");
            }
        }
        if self.running.as_ref().is_some_and(|r| !r.online()) {
            let r = self.stop();
            self.report(r, "The listener stopped. Restart the host.");
        }
        self.navigation(ctx);
        CentralPanel::default()
            .frame(Frame::new().fill(BG).inner_margin(28))
            .show(ctx, |ui| {
                ScrollArea::vertical()
                    .auto_shrink([false, false])
                    .show(ui, |ui| {
                        let count = self
                            .running
                            .as_ref()
                            .and_then(|r| r.hub.try_lock().ok().map(|h| h.pending_count()))
                            .unwrap_or_default();
                        if count > 0
                            && self.page != 4
                            && action(
                                ui,
                                &format!("Review device requests in Security  ({count})"),
                                true,
                            )
                        {
                            self.page = 4;
                        }
                        if self.page != 0 {
                            ui.label(title_font(
                                ui,
                                [
                                    "",
                                    "Connection",
                                    "Local storage",
                                    "Getting started",
                                    "Security",
                                ][self.page],
                                32.,
                            ));
                            ui.add_space(8.);
                        }
                        if !self.notice.is_empty() {
                            ui.colored_label(if self.error { BAD } else { GOOD }, &self.notice);
                            ui.add_space(3.);
                        }
                        match self.page {
                            0 => self.host(ui),
                            1 => self.settings(ui),
                            2 => self.storage(ui),
                            4 => self.security(ui),
                            _ => self.guide(ui),
                        }
                    });
            });
    }
}
fn style(ctx: &egui::Context) {
    let mut fonts = FontDefinitions::default();
    for (file, name, family) in [
        ("segoeui.ttf", "body", FontFamily::Proportional),
        ("georgia.ttf", "title", FontFamily::Name("title".into())),
    ] {
        if let Ok(bytes) = fs::read(Path::new(r"C:\Windows\Fonts").join(file)) {
            fonts
                .font_data
                .insert(name.into(), FontData::from_owned(bytes).into());
            fonts
                .families
                .entry(family)
                .or_default()
                .insert(0, name.into());
            if name == "title" {
                ctx.data_mut(|d| d.insert_temp(Id::new("serif"), true));
            }
        }
    }
    ctx.set_fonts(fonts);
    let mut v = Visuals::light();
    v.override_text_color = Some(INK);
    v.panel_fill = BG;
    v.window_fill = PANEL;
    v.widgets.inactive.weak_bg_fill = Color32::from_rgb(235, 238, 234);
    v.widgets.inactive.bg_stroke = Stroke::new(1_f32, BORDER);
    v.widgets.hovered.weak_bg_fill = Color32::from_rgb(220, 230, 224);
    v.selection.bg_fill = Color32::from_rgb(246, 219, 152);
    v.hyperlink_color = GOOD;
    ctx.set_visuals(v);
    ctx.style_mut(|s| {
        s.spacing.item_spacing = vec2(10., 9.);
        s.spacing.button_padding = vec2(13., 8.);
        s.spacing.interact_size.y = 33.;
        s.text_styles
            .insert(TextStyle::Body, FontId::proportional(15.));
        s.text_styles
            .insert(TextStyle::Button, FontId::proportional(14.));
    });
}
impl eframe::App for Desktop {
    fn update(&mut self, ctx: &egui::Context, _: &mut eframe::Frame) {
        while let Some(event) = self.tray.as_ref().and_then(crate::tray::Tray::poll) {
            match event {
                crate::tray::Action::Open => self.page = 0,
                crate::tray::Action::Start if self.running.is_none() => {
                    let r = self.start();
                    self.report(r, "Private host started.")
                }
                crate::tray::Action::Stop => {
                    let result = self.stop();
                    self.report(result, "Host stopped.")
                }
                crate::tray::Action::Lost => {
                    self.tray = None;
                    self.report(
                        Err(anyhow::anyhow!(
                            "Windows lost the tray icon. Studio has reopened."
                        )),
                        "",
                    );
                }
                _ => {}
            }
        }
        self.draw(ctx);
    }
    fn on_exit(&mut self, _: Option<&eframe::glow::Context>) {
        let _ = self.stop();
    }
}
pub fn run() -> Result<()> {
    let home = config::home()?;
    let mut app = match Desktop::new(home.clone()) {
        Ok(app) => app,
        Err(_) if crate::tray::restore_existing(&home) => return Ok(()),
        Err(error) => return Err(error),
    };
    let opt = eframe::NativeOptions {
        viewport: ViewportBuilder::default()
            .with_icon(egui::IconData {
                rgba: include_bytes!("icon.rgba").to_vec(),
                width: 48,
                height: 48,
            })
            .with_title("Twinframe   /   Studio")
            .with_inner_size([1000., 720.])
            .with_min_inner_size([820., 580.]),
        ..Default::default()
    };
    eframe::run_native(
        "Twinframe",
        opt,
        Box::new(move |cc| {
            style(&cc.egui_ctx);
            app.window = crate::tray::Studio::register(cc, &home);
            Ok(Box::new(app))
        }),
    )
    .map_err(|e| anyhow::anyhow!("{e}"))
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn desktop_lifecycle() -> Result<()> {
        let home = PathBuf::from(".cache").join(format!("ui-{}", crate::storage::uid()));
        fs::create_dir_all(&home)?;
        let mut app = Desktop::new(home.clone())?;
        assert!(config::lock(&home).is_err());
        let ctx = egui::Context::default();
        style(&ctx);
        for page in [0, 4, 1, 2, 3, 0] {
            app.page = page;
            let out = ctx.run(
                RawInput {
                    screen_rect: Some(Rect::from_min_size(Pos2::ZERO, vec2(970., 710.))),
                    ..Default::default()
                },
                |ctx| app.draw(ctx),
            );
            assert!(out.shapes.len() > 10);
            if page == 0 {
                assert!(
                    out.shapes.iter().any(|s| matches!(&s.shape,Shape::Text(t)
                    if t.galley.text()=="DRIFT" && t.pos.x>710.)),
                    "Studio viewer columns must be separated"
                );
                for label in [
                    "Start host",
                    "Pair the extension",
                    "Enable internet guests",
                    "DRIFT",
                ] {
                    assert!(
                        out.shapes.iter().any(|s| matches!(&s.shape, Shape::Text(t)
                        if t.galley.text()==label && t.pos.y < 675.)),
                        "Studio control below fold: {label}"
                    );
                }
            }
        }
        app.cfg.host = Ipv4Addr::LOCALHOST;
        app.cfg.port = std::net::TcpListener::bind("127.0.0.1:0")?
            .local_addr()?
            .port();
        app.start()?;
        let h = app.running.as_ref().unwrap();
        assert_ne!(h.pairing(), h.pairing());
        health(h)?;
        assert!(app.backup()?.exists());
        app.page = 4;
        let out = ctx.run(
            egui::RawInput {
                screen_rect: Some(Rect::from_min_size(Pos2::ZERO, vec2(970., 710.))),
                ..Default::default()
            },
            |ctx| app.draw(ctx),
        );
        for label in ["Stop all", "Pairing requests", "Invitations", "Revoke"] {
            assert!(
                out.shapes
                    .iter()
                    .any(|s| matches!(&s.shape,Shape::Text(t) if t.galley.text()==label)),
                "Missing {label}"
            );
        }
        app.emergency();
        assert!(app.running.is_none() && app.funnel.is_none() && !app.error);
        app.start()?;
        app.stop()?;
        Ok(())
    }
}
