use crate::{
    party::Hub,
    storage::{snapshot, uid},
};
use anyhow::{ensure, Context, Result};
use axum::{
    extract::{
        ws::{Message, WebSocket},
        State, WebSocketUpgrade,
    },
    http::{HeaderMap, StatusCode},
    response::{IntoResponse, Response},
    routing::get,
    Json, Router,
};
use serde_json::{json, Value};
use std::{
    net::{Ipv4Addr, SocketAddr, TcpListener},
    path::Path as FilePath,
    sync::{Arc, Mutex},
    thread,
    time::Duration,
};
use tokio::{
    sync::{mpsc, watch, Semaphore},
    time::{interval, timeout},
};

const ORIGIN: &str = "chrome-extension://kmcodejeophehoglponofcnalfimmakd";
pub fn allowed(ip: Ipv4Addr) -> bool {
    let [a, b, ..] = ip.octets();
    ip == Ipv4Addr::LOCALHOST || ip.is_private() || (a == 100 && (64..=127).contains(&b))
}
#[derive(Clone)]
struct App {
    starts: Arc<Mutex<crate::guard::Budget>>,
    requests: Arc<Mutex<crate::guard::Budget>>,
    slots: Arc<Semaphore>,
    remote: bool,
    hub: Arc<Mutex<Hub>>,
    stop: watch::Receiver<bool>,
}
pub struct Running {
    runtime: tokio::runtime::Handle,
    pub addr: SocketAddr,
    pub hub: Arc<Mutex<Hub>>,
    stop: watch::Sender<bool>,
    thread: Option<thread::JoinHandle<Result<()>>>,
}
impl Running {
    pub fn start(ip: Ipv4Addr, port: u16, db: &FilePath) -> Result<Self> {
        ensure!(
            allowed(ip),
            "Choose a local, private LAN or Tailscale IPv4 address"
        );
        let listener = TcpListener::bind((ip, port))
            .context("Cannot listen here. Check the network address and port.")?;
        let addr = listener.local_addr()?;
        listener.set_nonblocking(true)?;
        let hub = Arc::new(Mutex::new(Hub::new(db)?));
        let (stop, mut rx) = watch::channel(false);
        let state = App {
            starts: Arc::new(Mutex::new(crate::guard::Budget::new(24, 10))),
            requests: Arc::new(Mutex::new(crate::guard::Budget::new(240, 10))),
            slots: Arc::new(Semaphore::new(32)),
            remote: false,
            hub: hub.clone(),
            stop: rx.clone(),
        };
        let rt = tokio::runtime::Builder::new_multi_thread()
            .worker_threads(3)
            .enable_all()
            .build()?;
        let runtime = rt.handle().clone();
        let thread = thread::spawn(move || {
            rt.block_on(async move {
                let listener = tokio::net::TcpListener::from_std(listener)?;
                let router = Router::new()
                    .route("/join", get(join_page))
                    .route("/status", get(status))
                    .route("/channel", get(upgrade))
                    .layer(axum::middleware::from_fn_with_state(state.clone(), limit))
                    .with_state(state.clone());
                let mut ticks = interval(Duration::from_secs(1));
                ticks.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
                let server = axum::serve(listener, router).into_future();
                tokio::pin!(server);
                loop {
                    tokio::select! {
                        _ = rx.changed() => break,
                        _ = ticks.tick() => {
                            if let Err(e) = state.hub.lock().unwrap().tick() {
                                eprintln!("{e}")
                            }
                        },
                        result = &mut server => { result?; break }
                    }
                }
                state.hub.lock().unwrap().flush()?;
                Ok(())
            })
        });
        Ok(Self {
            runtime,
            addr,
            hub,
            stop,
            thread: Some(thread),
        })
    }
    pub fn online(&self) -> bool {
        self.thread.as_ref().is_some_and(|t| !t.is_finished())
    }
    // The public proxy targets a separate, ephemeral loopback port. Never
    // forward the private listener, including its media and admin routes.
    pub fn guest_listener(&self) -> Result<GuestListener> {
        self.hub.lock().unwrap().begin_guest_timer();
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0))?;
        let addr = listener.local_addr()?;
        listener.set_nonblocking(true)?;
        let (stop, mut rx) = watch::channel(false);
        let state = App {
            starts: Arc::new(Mutex::new(crate::guard::Budget::new(24, 10))),
            requests: Arc::new(Mutex::new(crate::guard::Budget::new(240, 10))),
            slots: Arc::new(Semaphore::new(32)),
            remote: true,
            hub: self.hub.clone(),
            stop: rx.clone(),
        };
        let _guard = self.runtime.enter();
        let listener = tokio::net::TcpListener::from_std(listener)?;
        let idle = Arc::new(std::sync::atomic::AtomicU32::new(10));
        let minutes = idle.clone();
        let cancel = stop.clone();
        let task = self.runtime.spawn(async move {
            let hub = state.hub.clone();
            let router = Router::new()
                .route("/join", get(join_page))
                .route("/status", get(status))
                .route("/channel", get(upgrade))
                .layer(axum::middleware::from_fn_with_state(state.clone(), limit))
                .with_state(state);
            tokio::select! {
                _ = rx.changed() => (),
                _ = axum::serve(listener,router).into_future() => (),
                _ = async {
                    loop {
                        tokio::time::sleep(Duration::from_secs(1)).await;
                        let mut hub=hub.lock().unwrap();
                        if hub.guest_idle(minutes.load(std::sync::atomic::Ordering::Relaxed)){
                            hub.audit("Guest access closed after idle timeout");
                            hub.internet_guests(None);
                            break;
                        }
                    }
                } => {let _=cancel.send(true);},
            }
        });
        Ok(GuestListener {
            idle,
            addr,
            hub: self.hub.clone(),
            stop,
            task,
            endpoint: None,
        })
    }
    pub fn pairing(&self) -> String {
        format!("{}/{}", self.addr, self.hub.lock().unwrap().bootstrap())
    }
    pub fn backup(&self, path: &FilePath) -> Result<()> {
        let mut h = self.hub.lock().unwrap();
        h.flush()?;
        snapshot(&h.db, path)
    }
    pub fn shutdown(&mut self) -> Result<()> {
        let _ = self.stop.send(true);
        if let Some(t) = self.thread.take() {
            t.join()
                .map_err(|_| anyhow::anyhow!("Host stopped unexpectedly"))??
        }
        Ok(())
    }
}
pub struct GuestListener {
    idle: Arc<std::sync::atomic::AtomicU32>,
    pub addr: SocketAddr,
    pub endpoint: Option<String>,
    hub: Arc<Mutex<Hub>>,
    stop: watch::Sender<bool>,
    task: tokio::task::JoinHandle<()>,
}
impl GuestListener {
    pub fn set_idle(&self, minutes: u32) {
        self.idle
            .store(minutes.clamp(1, 120), std::sync::atomic::Ordering::Relaxed);
    }
    pub fn routes(&mut self, primary: &str, alternate: Option<String>) -> Result<()> {
        ensure!(
            self.online()
                && crate::funnel::valid_endpoint(primary)
                && alternate
                    .as_deref()
                    .is_none_or(crate::funnel::valid_endpoint),
            "Invalid guest route"
        );
        let mut hub = self.hub.lock().unwrap();
        if self.endpoint.as_deref() != Some(primary) {
            self.endpoint = Some(primary.to_owned());
            hub.internet_guests(self.endpoint.clone());
        }
        hub.alternate = alternate;
        Ok(())
    }
    pub fn online(&self) -> bool {
        !self.task.is_finished()
    }
    pub fn activate(&mut self, endpoint: &str) -> Result<()> {
        ensure!(
            self.online() && self.endpoint.is_none(),
            "Guest listener unavailable"
        );
        ensure!(
            crate::funnel::valid_endpoint(endpoint),
            "Unexpected guest address"
        );
        self.routes(endpoint, None)
    }
}
impl Drop for GuestListener {
    fn drop(&mut self) {
        let _ = self.stop.send(true);
        if self.endpoint.is_some() {
            self.hub.lock().unwrap().internet_guests(None);
        }
    }
}
impl Drop for Running {
    fn drop(&mut self) {
        let _ = self.shutdown();
    }
}
use std::future::IntoFuture;
async fn join_page() -> impl IntoResponse {
    ([("referrer-policy","no-referrer"),("cache-control","no-store"),
      ("content-security-policy","default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'")],
      axum::response::Html(include_str!("join.html")))
}
pub fn extension_origin(origin: &str) -> bool {
    let Some((scheme, host)) = origin.split_once("://") else {
        return false;
    };
    match scheme {
        "moz-extension" | "safari-web-extension" => {
            host.len() == 36
                && host.bytes().enumerate().all(|(i, b)| {
                    if matches!(i, 8 | 13 | 18 | 23) {
                        b == b'-'
                    } else {
                        b.is_ascii_hexdigit()
                    }
                })
        }
        "chrome-extension" => host.len() == 32 && host.bytes().all(|b| (b'a'..=b'p').contains(&b)),
        _ => false,
    }
}
fn approved(app: &App, origin: &str) -> bool {
    origin == ORIGIN
        || (extension_origin(origin) && app.hub.lock().unwrap().browser_origins.contains(origin))
}
async fn status(State(app): State<App>, headers: HeaderMap) -> impl IntoResponse {
    let origin = headers
        .get("origin")
        .and_then(|v| v.to_str().ok())
        .filter(|s| approved(&app, s))
        .unwrap_or(ORIGIN)
        .to_owned();
    (
        [
            ("access-control-allow-origin", origin),
            ("cache-control", "no-store".to_string()),
        ],
        Json(if app.remote {
            json!({"service":"Twinframe","guest":true,"session":app.hub.lock().unwrap().session})
        } else {
            json!({"service":"Twinframe","online":app.hub.lock().unwrap().online()})
        }),
    )
}
async fn limit(
    State(app): State<App>,
    req: axum::extract::Request,
    next: axum::middleware::Next,
) -> Response {
    if *app.stop.borrow() {
        return StatusCode::SERVICE_UNAVAILABLE.into_response();
    }
    if !app.requests.lock().unwrap().allow() {
        return StatusCode::TOO_MANY_REQUESTS.into_response();
    }
    next.run(req).await
}
async fn upgrade(State(app): State<App>, headers: HeaderMap, ws: WebSocketUpgrade) -> Response {
    if !headers
        .get("origin")
        .and_then(|v| v.to_str().ok())
        .is_some_and(|s| approved(&app, s))
    {
        return StatusCode::FORBIDDEN.into_response();
    }
    if !app.starts.lock().unwrap().allow() {
        return StatusCode::TOO_MANY_REQUESTS.into_response();
    }
    let Ok(permit) = app.slots.clone().try_acquire_owned() else {
        return StatusCode::TOO_MANY_REQUESTS.into_response();
    };
    ws.max_message_size(24592)
        .max_frame_size(24592)
        .on_upgrade(move |s| async move {
            let _permit = permit;
            session(app, s).await;
        })
}
// No application data, including authentication, is accepted before
// completing IK and confirming the client's possession of the transport key.
struct Pipe {
    ws: WebSocket,
    link: snow::TransportState,
}
impl Pipe {
    async fn handshake(app: &App, mut ws: WebSocket) -> Result<(Self, String)> {
        let mut h = app.hub.lock().unwrap().identity.responder()?;
        let Some(Ok(Message::Binary(first))) = ws.recv().await else {
            anyhow::bail!("Handshake required")
        };
        let mut buf = [0; 256];
        ensure!(
            first.len() <= 256 && h.read_message(&first, &mut buf)? == 0,
            "Invalid handshake"
        );
        let fingerprint = crate::storage::digest(&base64::Engine::encode(
            &base64::engine::general_purpose::URL_SAFE_NO_PAD,
            h.get_remote_static().context("Missing public key")?,
        ));
        let n = h.write_message(&[], &mut buf)?;
        ws.send(Message::Binary(buf[..n].to_vec().into())).await?;
        Ok((
            Self {
                ws,
                link: h.into_transport_mode()?,
            },
            fingerprint,
        ))
    }
    async fn read(&mut self) -> Result<String> {
        let Some(Ok(Message::Binary(message))) = self.ws.recv().await else {
            anyhow::bail!("Session closed")
        };
        ensure!(message.len() <= 24592, "Request too large");
        let mut out = vec![0; message.len()];
        let n = self.link.read_message(&message, &mut out)?;
        out.truncate(n);
        Ok(String::from_utf8(out)?)
    }
    async fn send(&mut self, text: &str) -> Result<()> {
        ensure!(text.len() <= 4 * 1024 * 1024, "Response too large");
        let mut rest = text.as_bytes();
        while !rest.is_empty() {
            let (chunk, left) = rest.split_at(rest.len().min(48000));
            let mut plain = Vec::with_capacity(chunk.len() + 1);
            plain.push(u8::from(left.is_empty()));
            plain.extend_from_slice(chunk);
            let mut encrypted = vec![0; plain.len() + 16];
            let n = self.link.write_message(&plain, &mut encrypted)?;
            encrypted.truncate(n);
            self.ws.send(Message::Binary(encrypted.into())).await?;
            rest = left;
        }
        Ok(())
    }
}
async fn authorize(
    app: &mut App,
    id: &str,
    pipe: &mut Pipe,
    fingerprint: &str,
    tx: mpsc::Sender<String>,
) -> Result<()> {
    let text = timeout(Duration::from_secs(8), pipe.read()).await??;
    ensure!(text.len() <= 1024, "Invalid pairing");
    let auth: Value = serde_json::from_str(&text)?;
    ensure!(
        auth.as_object().is_some_and(|o| o.len() <= 2
            && o.iter().all(
                |(key, v)| matches!(key.as_str(), "name" | "code" | "device") && v.is_string()
            )),
        "Invalid pairing"
    );
    let remote = app.remote;
    let pending = {
        let mut hub = app.hub.lock().unwrap();
        ensure!(!*app.stop.borrow(), "Host stopped");
        hub.request(id, &auth, remote, fingerprint)?
    };
    if pending {
        pipe.send(&format!("45{}", json!({"match":&id[..8]})))
            .await?;
        let mut wait = interval(Duration::from_millis(350));
        let mut ping = interval(Duration::from_secs(12));
        let mut attempts = crate::guard::Budget::new(5, 10);
        loop {
            tokio::select! {
                _=app.stop.changed()=>anyhow::bail!("Host stopped"),
                _=wait.tick()=>if !app.hub.lock().unwrap().waiting(id)?{break},
                _=ping.tick()=>pipe.send("2").await?,
                msg=pipe.read()=> ensure!(attempts.allow() && msg?=="3","Approval pending"),
            }
        }
    }
    let mut hub = app.hub.lock().unwrap();
    ensure!(!*app.stop.borrow(), "Access stopped");
    hub.login(id, &auth, tx, remote, fingerprint)
}
async fn session(mut app: App, socket: WebSocket) {
    let Ok(Ok((mut pipe, key))) =
        timeout(Duration::from_secs(8), Pipe::handshake(&app, socket)).await
    else {
        return;
    };
    let id = uid();
    let (tx, mut rx) = mpsc::channel(48);
    if let Err(e) = authorize(&mut app, &id, &mut pipe, &key, tx).await {
        {
            let mut hub = app.hub.lock().unwrap();
            hub.cancel_request(&id);
            hub.disconnect(&id);
            hub.audit("Connection not authorized");
        }
        let err = if e.downcast_ref::<rusqlite::Error>().is_some() {
            "Pairing unavailable. Check trusted devices.".to_owned()
        } else {
            e.to_string()
        };
        let _ = timeout(
            Duration::from_secs(2),
            pipe.send(&format!("44{}", json!({"message":err}))),
        )
        .await;
        return;
    }
    let mut heartbeat = interval(Duration::from_secs(15));
    let mut pong = std::time::Instant::now();
    let mut messages = crate::guard::Budget::new(120, 5);
    let mut chats = crate::guard::Budget::new(12, 5);
    let mut queries = crate::guard::Budget::new(8, 5);
    loop {
        let outgoing = tokio::select! {
            biased;
            _=app.stop.changed()=>break,
            _=heartbeat.tick()=>{
                if pong.elapsed()>Duration::from_secs(35){break}
                "2".to_string()
            },
            message=rx.recv()=>match message{Some(m)=>m,None=>break},
            frame=pipe.read()=>{
                let Ok(s)=frame else{break};
                if !messages.allow(){app.hub.lock().unwrap().audit("Message rate limit reached");break}
                if s=="3"{pong=std::time::Instant::now();continue}
                let Some((ack,action))=s.strip_prefix("42").and_then(parse_action) else{break};
                let mut hub=app.hub.lock().unwrap();
                let allowed=match action["type"].as_str(){
                    Some("chat"|"react"|"typing")=>chats.allow(),
                    Some("messages"|"queue"|"vote"|"rules"|"mute"|"profile"|"link"|"invite"|"create"|"refresh")=>queries.allow(),
                    _=>true
                };
                let result=if allowed {hub.action(&id,action).unwrap_or_else(|e|json!({"error":if e.downcast_ref::<rusqlite::Error>().is_some(){"Operation unavailable".to_string()}else{e.to_string()}}))}
                    else{json!({"error":"Please slow down and retry in five seconds"})};
                hub.ack(&id,format!("43{ack}{}",json!([result])));
                continue;
            }
        };
        let close = outgoing == "41";
        if !matches!(
            timeout(Duration::from_secs(5), pipe.send(&outgoing)).await,
            Ok(Ok(()))
        ) || close
        {
            break;
        }
    }
    app.hub.lock().unwrap().disconnect(&id);
}
fn parse_action(s: &str) -> Option<(&str, Value)> {
    let (ack, raw) = s.split_at(s.find('[')?);
    if ack.is_empty() || ack.len() > 16 || !ack.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    let (event, payload): (String, Value) = serde_json::from_str(raw).ok()?;
    let fields = payload.as_object()?;
    // Room commands are flat except for one media descriptor or session description.
    if event != "action" || fields.len() > 24 || !payload["type"].is_string() {
        return None;
    }
    for (key, value) in fields {
        if key.len() > 32 {
            return None;
        }
        if matches!(key.as_str(), "media" | "data") {
            let nested = value.as_object()?;
            if nested.len() > 6 || !nested.iter().all(|(k, v)| k.len() <= 32 && v.is_string()) {
                return None;
            }
        } else if value.is_object() || value.is_array() {
            return None;
        }
    }
    Some((ack, payload))
}
