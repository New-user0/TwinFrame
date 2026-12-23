use crate::storage::*;
use anyhow::{bail, ensure, Context, Result};
use rusqlite::{params, Connection, OptionalExtension};
use serde_json::{json, Value as V};
use std::{collections::HashMap, path::Path, time::Instant};
use tokio::sync::mpsc::Sender;

mod security;
mod social;
use security::*;
struct Invite {
    issuer: Option<String>,
    tag: String,
    remote: bool,
    admin: bool,
    room: Option<String>,
    user: Option<String>,
    expires: i64,
}
struct Peer {
    sample: social::Sample,
    expires: i64,
    remote: bool,
    user: String,
    device: String,
    name: String,
    admin: bool,
    tx: Sender<String>,
    room: String,
    status: String,
    since: i64,
    call: bool,
    latency: Option<u64>,
    jitter: Option<u64>,
    route: String,
    drift: Option<(i64, i64)>,
    measured: i64,
}
pub struct Viewer {
    pub name: String,
    pub status: String,
    pub route: String,
    pub latency: Option<u64>,
    pub jitter: Option<u64>,
    pub drift: Option<i64>,
    pub quality: i32,
}
impl Peer {
    fn viewer(&self, now: i64) -> Viewer {
        let current = now - self.measured < 12500;
        let latency = self.latency.filter(|_| current);
        let jitter = self.jitter.filter(|_| current);
        Viewer {
            name: self.name.clone(),
            status: self.status.clone(),
            route: self.route.clone(),
            quality: crate::sync::quality(
                latency.map_or(-1, |n| n as i32),
                jitter.map_or(-1, |n| n as i32),
            ),
            latency,
            jitter,
            drift: self
                .drift
                .filter(|(_, at)| self.status == "ready" && now - at < 6000)
                .map(|d| d.0),
        }
    }
    fn send(&self, event: &str, value: V) {
        let _ = self.tx.try_send(format!("42{}", json!([event, value])));
    }
}
struct Room {
    owner: String,
    name: String,
    leader: String,
    state: V,
    shared: bool,
    wait: bool,
    held: bool,
    at: i64,
    seq: u64,
    saved: i64,
}
impl Room {
    fn advance(&mut self, now: i64) {
        if self.state["playing"] == true && !self.held {
            if now < self.at {
                return;
            }
            if now > self.at {
                self.state["position"] = json!(crate::sync::project(
                    self.state["position"].as_f64().unwrap_or_default(),
                    self.state["rate"].as_f64().unwrap_or(1.),
                    (now - self.at) as f64,
                ));
            }
        }
        self.at = now;
    }
}
pub struct Hub {
    pub browser_origins: std::collections::HashSet<String>,
    pub identity: crate::guard::Identity,
    pending: HashMap<String, Pending>,
    last_guest: i64,
    temp_id: i64,
    last_prune: i64,
    guest_endpoint: Option<String>,
    pub alternate: Option<String>,
    pub session: String,
    pub db: Connection,
    invites: HashMap<String, Invite>,
    clients: HashMap<String, Peer>,
    rooms: HashMap<String, Room>,
    epoch: i64,
    started: Instant,
}
impl Hub {
    pub fn ack(&self, id: &str, msg: String) {
        if let Some(p) = self.clients.get(id) {
            let _ = p.tx.try_send(msg);
        }
    }
    pub fn new(path: &Path) -> Result<Self> {
        Ok(Self {
            browser_origins: Default::default(),
            identity: crate::guard::Identity::load(path)?,
            pending: HashMap::new(),
            last_guest: wall(),
            temp_id: 0,
            last_prune: wall(),
            guest_endpoint: None,
            alternate: None,
            session: uid(),
            db: database(path)?,
            clients: HashMap::new(),
            rooms: HashMap::new(),
            invites: HashMap::new(),
            started: Instant::now(),
            epoch: wall(),
        })
    }
    pub fn now(&self) -> i64 {
        self.epoch + self.started.elapsed().as_millis() as i64
    }
    pub fn online(&self) -> usize {
        self.clients.len()
    }
    pub fn people(&self) -> Vec<Viewer> {
        let mut rows: Vec<_> = self
            .clients
            .values()
            .map(|p| p.viewer(self.now()))
            .collect();
        rows.sort_by(|a, b| a.name.cmp(&b.name));
        rows
    }
    pub fn bootstrap(&mut self) -> String {
        self.invites.retain(|_, i| !i.admin);
        self.offer(true, None, None, false, None)
    }
    pub fn internet_guests(&mut self, endpoint: Option<String>) {
        self.alternate = None;
        let was_enabled = self.guest_endpoint.is_some();
        self.guest_endpoint = endpoint;
        if was_enabled && self.guest_endpoint.is_some() {
            return;
        }
        self.session = uid();
        self.last_guest = self.now();
        self.audit(if self.guest_endpoint.is_some() {
            "Internet access enabled"
        } else {
            "Internet access stopped"
        });
        self.invites.retain(|_, i| !i.remote);
        let guests: Vec<_> = self
            .clients
            .iter()
            .filter(|(_, p)| p.remote)
            .map(|(id, _)| id.clone())
            .collect();
        for id in guests {
            self.disconnect(&id);
        }
    }
    fn invite_status(&self, offer: &Invite, name: &str, status: &str) {
        if let (Some(device), Some(room)) = (&offer.issuer, &offer.room) {
            for p in self
                .clients
                .values()
                .filter(|p| &p.device == device && &p.room == room && p.admin)
            {
                p.send(
                    "invitation",
                    json!({"tag":offer.tag,"name":name,"status":status}),
                );
            }
        }
    }
    fn offer(
        &mut self,
        admin: bool,
        user: Option<String>,
        room: Option<String>,
        remote: bool,
        issuer: Option<String>,
    ) -> String {
        let code = format!("{}.{}", uid(), self.identity.pin);
        self.audit("Invitation created");
        self.invites.insert(
            code.clone(),
            Invite {
                issuer,
                tag: uid(),
                remote,
                admin,
                user,
                room,
                expires: self.now() + PAIR_MS,
            },
        );
        code
    }
    fn consume(&mut self, code: &str, remote: bool, room_only: bool) -> Result<Invite> {
        ensure!(
            self.invites.get(code).is_some_and(|i| i.remote == remote
                && (!remote || !i.admin)
                && (!room_only || i.room.is_some())),
            "Code expired, already used or invalid for this connection. Request a new invitation."
        );
        ensure!(
            !self.pending.values().any(|p| p.code == code),
            "Already awaiting approval"
        );
        self.invites
            .remove(code)
            .filter(|i| i.expires > self.now())
            .context("Code expired or already used")
    }
    fn account(&self, id: &str) -> Result<()> {
        let c = &self.clients[id];
        let rooms=rows(&self.db,"SELECT r.id,r.name FROM rooms r JOIN members m ON m.room=r.id WHERE m.uid=? ORDER BY r.rowid",[&c.user])?;
        let devices = rows(
            &self.db,
            "SELECT id,label FROM devices WHERE uid=?",
            [&c.user],
        )?;
        let profile = self
            .db
            .query_row(
                "SELECT avatar,color FROM profiles WHERE uid=?",
                [&c.user],
                |r| Ok(json!({"avatar":r.get::<_,u8>(0)?,"color":r.get::<_,u8>(1)?})),
            )
            .optional()?;
        c.send("account",json!({"profile":profile,"id":c.user,"admin":u8::from(c.admin),"name":c.name,"rooms":rooms,"devices":devices,"device":c.device}));
        Ok(())
    }
    pub fn login(
        &mut self,
        id: &str,
        auth: &V,
        tx: Sender<String>,
        remote: bool,
        fingerprint: &str,
    ) -> Result<()> {
        ensure!(
            !remote || self.guest_endpoint.is_some(),
            "Internet guests are disabled"
        );
        let mut paired = None;
        let now = self.now();
        let mut expires = now + SESSION_MS;
        let (device, user): (String, String) = if auth["device"].is_string() {
            let (device,user,until):(String,String,i64)=self.db.query_row(
                "SELECT d.id,d.uid,t.until_ms FROM devices d JOIN trust t ON t.device=d.id WHERE d.id=? AND d.secret=? AND t.until_ms>? AND t.scope=?",
                params![field(auth,"device",60)?,fingerprint,now,remote],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?))).optional()?.context("Device revoked or expired. Pair again.")?;
            expires = expires.min(until);
            (device, user)
        } else {
            let p = self.pending.remove(id).context("Host approval required")?;
            ensure!(
                p.approved && p.expires > now && p.fingerprint == fingerprint,
                "Not approved"
            );
            let name = p.name;
            let invite = self.consume(&p.code, remote, false)?;
            // A browser can pair again after an offline sign-out or a route change.
            let previous = self
                .db
                .query_row(
                    "SELECT id FROM devices WHERE secret=?",
                    [fingerprint],
                    |r| r.get::<_, String>(0),
                )
                .optional()?;
            if let Some(previous) = previous {
                self.revoke_device(&previous, false)?;
            }
            let tr = self.db.transaction()?;
            let user = if invite.admin {
                tr.query_row("SELECT id FROM users WHERE admin=1", [], |r| r.get(0))
                    .optional()?
            } else {
                invite.user
            }
            .unwrap_or_else(uid);
            tr.execute(
                "INSERT OR IGNORE INTO users VALUES(?,?,?)",
                params![user, name, invite.admin],
            )?;
            if let Some(ref room) = invite.room {
                tr.execute("INSERT OR IGNORE INTO members VALUES(?,?)", [room, &user])?;
            }

            let device = uid();
            tr.execute(
                "INSERT INTO devices VALUES(?,?,?,?)",
                params![device, user, fingerprint, name],
            )?;
            tr.execute(
                "INSERT INTO trust VALUES(?,?,?)",
                params![device, now + TRUST_MS, remote],
            )?;
            tr.commit()?;
            if let (Some(device), Some(room)) = (&invite.issuer, &invite.room) {
                for p in self
                    .clients
                    .values()
                    .filter(|p| &p.device == device && &p.room == room && p.admin)
                {
                    p.send(
                        "invitation",
                        json!({"tag":invite.tag,"name":name,"status":"Admitted"}),
                    );
                }
            }
            paired = Some(json!({"device":device,"room":invite.room}));
            (device, user)
        };
        let (name, admin): (String, bool) =
            self.db
                .query_row("SELECT name,admin FROM users WHERE id=?", [&user], |r| {
                    Ok((r.get(0)?, r.get(1)?))
                })?;
        ensure!(!remote || !admin, "Use a guest invitation");
        let p = Peer {
            sample: Default::default(),
            expires,
            remote,
            user,
            device,
            admin,
            name,
            tx,
            room: String::new(),
            status: "idle".into(),
            since: self.now(),
            call: false,
            latency: None,
            jitter: None,
            route: if remote { "Internet" } else { "Private" }.into(),
            drift: None,
            measured: 0,
        };
        let _ = p.tx.try_send(format!("40{}", json!({"sid":id})));
        if let Some(data) = paired {
            p.send("paired", data)
        }
        self.audit(if remote {
            "Internet device connected"
        } else {
            "Private device connected"
        });
        self.clients.insert(id.into(), p);
        self.account(id)
    }
    fn broadcast(&self, room: &str, event: &str, data: V) {
        let msg = format!("42{}", json!([event, data]));
        for p in self.clients.values().filter(|p| p.room == room) {
            let _ = p.tx.try_send(msg.clone());
        }
    }
    fn sync(&mut self, id: &str) {
        let now = self.now();
        let Some(room) = self.rooms.get_mut(id) else {
            return;
        };
        room.advance(now);
        let mut held = false;
        let mut latency = 0;
        let mut peers = vec![];
        for (sid, p) in self.clients.iter().filter(|(_, p)| p.room == id) {
            held |= !room.state.is_null()
                && (sid == &room.leader || room.wait)
                && matches!(
                    p.status.as_str(),
                    "loading" | "ad" | "buffering" | "edition"
                );
            let v = p.viewer(now);
            latency = latency.max(v.latency.unwrap_or(0));
            peers.push(json!({"id":sid,"duration":p.sample.duration,"live":p.sample.live,"position":p.sample.position,"uid":p.user,"name":p.name,"call":p.call,"status":p.status,"latency":v.latency,"jitter":v.jitter,"drift":v.drift,"quality":v.quality,"route":v.route}));
        }
        // A held room releases everyone against one future host timestamp.
        if held {
            room.at = now;
        } else if room.held && room.state["playing"] == true {
            room.at = now + (latency as i64 + 450).clamp(650, 1400)
        }
        room.held = held;
        room.seq += 1;
        let edge = self.clients.get(&room.leader).and_then(|p| {
            if p.sample.live {
                p.sample.edge
            } else {
                None
            }
        });
        let payload = json!({"edge":edge,"id":id,"seq":room.seq,"state":room.state,"held":held,"leader":room.leader,"shared":room.shared,"wait":room.wait,"peers":peers,"at":room.at,"hostTime":now});
        self.broadcast(id, "sync", payload)
    }
    fn save(&mut self, id: &str) -> Result<()> {
        let now = self.now();
        let Some(p) = self.rooms.get_mut(id) else {
            return Ok(());
        };
        if p.state.is_null() {
            return Ok(());
        }
        p.advance(now);
        if self.db.query_row(
            "SELECT EXISTS(SELECT 1 FROM rules WHERE room=? AND days=-1)",
            [id],
            |r| r.get::<_, bool>(0),
        )? {
            p.saved = now;
            return Ok(());
        }
        let m = &p.state["media"];
        let tr = self.db.transaction()?;
        tr.execute(
            "UPDATE rooms SET current=? WHERE id=?",
            params![p.state.to_string(), id],
        )?;
        for c in self.clients.values().filter(|c| c.room == id) {
            if let Some(pos) = c.sample.position {
                tr.execute(
                    "INSERT OR REPLACE INTO progress VALUES(?,?,?,?)",
                    params![id, m["key"].as_str(), c.user, pos],
                )?;
            }
        }
        tr.execute("INSERT INTO media(room,key,info,position,watched) VALUES(?,?,?,?,?) ON CONFLICT(room,key) DO UPDATE SET info=excluded.info,position=excluded.position,watched=excluded.watched",params![id,m["key"].as_str(),m.to_string(),p.state["position"].as_f64(),wall()])?;
        tr.commit()?;
        p.saved = now;
        Ok(())
    }
    fn shelf(&self, id: &str) -> Result<()> {
        if self.preferences(id)?["days"] == -1 {
            self.broadcast(id, "shelf", json!({"history":[],"queue":[]}));
            return Ok(());
        }
        let all = rows(
            &self.db,
            "SELECT info,position,watched,queued FROM media WHERE room=? ORDER BY watched DESC LIMIT 500",
            [id],
        )?;
        let mut history = vec![];
        let mut queue = vec![];
        for row in all {
            let Ok(mut m) = serde_json::from_str::<V>(row["info"].as_str().context("Media")?)
                .map_err(anyhow::Error::from)
                .and_then(|v| media(&v))
            else {
                continue;
            };
            let saved_key = m["key"].as_str().unwrap_or_default().to_owned();
            let key = saved_key.as_str();
            if row["queued"].is_number() {
                m["votes"] = json!(self
                    .db
                    .prepare_cached("SELECT uid FROM votes WHERE room=? AND key=? LIMIT 128")?
                    .query_map([id, key], |r| r.get::<_, String>(0))?
                    .collect::<rusqlite::Result<Vec<_>>>()?);
            }
            m["together"]=json!(self.db.query_row("SELECT MIN(pos) FROM progress WHERE room=? AND key=? AND uid IN (SELECT uid FROM members WHERE room=?)",[id,key,id],|r|r.get::<_,Option<f64>>(0))?);
            m["position"] = json!(row["position"].as_f64().unwrap_or(0.));
            if row["watched"].is_number() && history.len() < 100 {
                history.push(m.clone());
            }
            if let Some(t) = row["queued"].as_i64() {
                queue.push((t, m));
            }
        }
        queue.sort_by_key(|v| {
            (
                std::cmp::Reverse(v.1["votes"].as_array().map_or(0, Vec::len)),
                v.0,
            )
        });
        self.broadcast(
            id,
            "shelf",
            json!({"history":history,"queue":queue.into_iter().map(|x|x.1).collect::<Vec<_>>()}),
        );
        Ok(())
    }
    fn leave(&mut self, id: &str) -> Result<()> {
        let now = self.now();
        if let Some(previous) = self
            .clients
            .get(id)
            .map(|c| c.room.clone())
            .filter(|r| !r.is_empty())
        {
            self.save(&previous)?;
        }
        let Some(c) = self.clients.get_mut(id) else {
            return Ok(());
        };
        c.drift = None;
        c.call = false;
        let room = std::mem::take(&mut c.room);
        if room.is_empty() {
            return Ok(());
        }
        let leaving = c.name.clone();
        self.announce(&room, &leaving, "left");
        let p = self.rooms.get_mut(&room).context("Unknown room")?;
        if p.leader == id {
            p.advance(now);
            if !p.state.is_null() {
                p.state["playing"] = json!(false)
            }
            p.leader = self
                .clients
                .iter()
                .filter(|(_, x)| x.room == room)
                .max_by_key(|(_, x)| x.user == p.owner)
                .map(|(k, _)| k.clone())
                .unwrap_or_default();
        }
        let empty = p.leader.is_empty();
        self.save(&room)?;
        if empty {
            self.rooms.remove(&room);
        } else {
            self.sync(&room);
        }
        Ok(())
    }
    pub fn disconnect(&mut self, id: &str) {
        if let Err(err) = self.leave(id) {
            eprintln!("Could not save room: {err}")
        }
        if self.clients.remove(id).is_some() {
            self.audit("Device disconnected");
        }
    }
    fn join(&mut self, id: &str, room: &str) -> Result<()> {
        ensure!(
            self.db.query_row(
                "SELECT EXISTS(SELECT 1 FROM members WHERE room=? AND uid=?)",
                [room, &self.clients[id].user],
                |r| r.get::<_, bool>(0)
            )?,
            "You are not a member"
        );
        if self.clients[id].room != room {
            if self.preferences(room)?["locked"] == true {
                ensure!(
                    self.db
                        .query_row("SELECT owner FROM rooms WHERE id=?", [room], |r| r
                            .get::<_, String>(0))?
                        == self.clients[id].user,
                    "The room is locked. Ask the owner to unlock it."
                )
            }
            self.leave(id)?;
            let now = self.now();
            if !self.rooms.contains_key(room) {
                let (name, owner, wait, shared, state): (
                    String,
                    String,
                    bool,
                    bool,
                    Option<String>,
                ) = self.db.query_row(
                    "SELECT name,owner,wait,shared,current FROM rooms WHERE id=?",
                    [room],
                    |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)),
                )?;
                let mut state = (if self.preferences(room)?["days"] == -1 {
                    None
                } else {
                    state
                })
                .map(|s| serde_json::from_str::<V>(&s))
                .transpose()?
                .unwrap_or_default();
                if !state.is_null() {
                    state = match media(&state["media"]) {
                        Ok(m) => {
                            json!({"media":m,"playing":false,"position":state["position"].as_f64().unwrap_or(0.).clamp(0.,1e8),"rate":state["rate"].as_f64().unwrap_or(1.).clamp(0.1,16.)})
                        }
                        Err(_) => V::Null,
                    }
                }
                self.rooms.insert(
                    room.into(),
                    Room {
                        name,
                        owner,
                        wait,
                        shared,
                        state,
                        held: false,
                        leader: id.into(),
                        seq: 0,
                        at: now,
                        saved: now,
                    },
                );
            }
            let p = self.clients.get_mut(id).unwrap();
            p.room = room.into();
            p.status = "idle".into();
            p.sample = Default::default();
            let who = p.name.clone();
            self.announce(room, &who, "joined");
        }
        self.announce_room(room)?;
        self.shelf(room)?;
        self.sync(room);
        Ok(())
    }
    pub fn action(&mut self, id: &str, a: V) -> Result<V> {
        let now = self.now();
        let peer = self.clients.get(id).context("Disconnected")?;
        ensure!(peer.expires > now, "Session expired");
        let remote = peer.remote;
        let me = peer.user.clone();
        let room = peer.room.clone();
        let kind = field(&a, "type", 24)?;
        let other = || field(&a, "id", 60);
        match kind {
            "profile" => self.update_profile(id, &a)?,
            "clock" => {
                let rtt = a["rtt"].as_u64().filter(|n| *n <= 5000);
                let c = self.clients.get_mut(id).unwrap();
                c.latency = rtt;
                c.jitter = a["jitter"].as_u64().filter(|n| *n <= 5000);
                c.measured = now;
                if remote {
                    if let Some(route) = a["route"]
                        .as_str()
                        .filter(|s| matches!(*s, "Tailscale" | "Cloudflare"))
                    {
                        c.route = route.into();
                    }
                }
                return Ok(json!({"hostTime":now}));
            }
            "create" => {
                ensure!(peer.admin, "Only the host can create a room");
                let r = uid();
                let tr = self.db.transaction()?;
                tr.execute(
                    "INSERT INTO rooms(id,name,owner,shared) VALUES(?,?,?,?)",
                    params![r, field(&a, "name", 60)?, me, a["shared"] == true],
                )?;
                tr.execute("INSERT INTO members VALUES(?,?)", [&r, &me])?;
                tr.execute(
                    "INSERT INTO rules(room,chat,reactions,locked) VALUES(?,?,?,?)",
                    params![
                        r,
                        a["chat"] != false,
                        a["reactions"] != false,
                        a["locked"] == true
                    ],
                )?;
                tr.commit()?;
                self.account(id)?;
                self.join(id, &r)?;
            }
            "redeem" => {
                let r = self
                    .consume(field(&a, "code", 80)?, remote, true)?
                    .room
                    .context("Use a room invitation")?;
                self.db
                    .execute("INSERT OR IGNORE INTO members VALUES(?,?)", [&r, &me])?;
                self.account(id)?;
                self.join(id, &r)?;
            }
            "join" => self.join(id, other()?)?,
            "leave" => {
                self.leave(id)?;
                self.clients[id].send("left", V::Null);
            }
            "link" => {
                ensure!(self.invites.len() < 32, "Too many invites");
                return Ok(
                    json!({"code":self.offer(false,Some(me),None,remote,Some(peer.device.clone()))}),
                );
            }
            "logout" => {
                let device = peer.device.clone();
                self.revoke_device(&device, false)?;
                return Ok(json!({}));
            }
            "refresh" => self.account(id)?,
            "cancel" => {
                let code = field(&a, "code", 80)?;
                let i = self.invites.get(code).context("Expired invitation")?;
                ensure!(
                    i.user.as_ref() == Some(&me)
                        || (i.room.as_ref() == Some(&room)
                            && self
                                .rooms
                                .get(&room)
                                .is_some_and(|p| p.owner == me || p.leader == id)),
                    "Permission denied"
                );
                self.invite_status(i, "", "Revoked");
                self.invites.remove(code);
                self.audit("Invitation cancelled");
            }
            "revoke" => {
                let device = other()?;
                ensure!(peer.device != device, "Cannot revoke this device");
                ensure!(
                    self.db.query_row(
                        "SELECT EXISTS(SELECT 1 FROM devices WHERE uid=? AND id=?)",
                        [me.as_str(), device],
                        |r| r.get::<_, bool>(0)
                    )?,
                    "Unknown device"
                );
                self.revoke_device(device, false)?;
                self.account(id)?;
            }
            _ => {
                let p = self.rooms.get(&room).context("Join a room first")?;
                let owner = p.owner == me;
                let lead = p.leader == id;
                if matches!(kind, "queue" | "vote") {
                    ensure!(
                        self.preferences(&room)?["days"] != -1,
                        "The watchlist is paused during a private session"
                    );
                }
                match kind {
                    "rules" | "mute" => self.rules_action(id, &a)?,
                    "vote" => {
                        let key = field(&a, "key", 1024)?;
                        ensure!(self.db.query_row("SELECT EXISTS(SELECT 1 FROM media WHERE room=? AND key=? AND queued IS NOT NULL)",[room.as_str(),key],|r|r.get::<_,bool>(0))?,"Choose a queued title");
                        if a["on"] == true {
                            self.db.execute(
                                "INSERT OR IGNORE INTO votes VALUES(?,?,?)",
                                [room.as_str(), key, me.as_str()],
                            )?;
                        } else {
                            self.db.execute(
                                "DELETE FROM votes WHERE room=? AND key=? AND uid=?",
                                [room.as_str(), key, me.as_str()],
                            )?;
                        }
                        self.shelf(&room)?;
                    }
                    "invite" => {
                        ensure!(
                            self.preferences(&room)?["locked"] != true,
                            "Unlock the room to invite"
                        );
                        ensure!(peer.admin && (owner || lead), "Only the host can invite");
                        ensure!(self.invites.len() < 32, "Too many invites");
                        let endpoint = self.guest_endpoint.clone();
                        let code = self.offer(
                            false,
                            None,
                            Some(room),
                            endpoint.is_some(),
                            Some(peer.device.clone()),
                        );
                        return Ok(
                            json!({"tag":self.invites[&code].tag,"code":code,"endpoint":endpoint,"alternate":self.alternate,"session":self.session}),
                        );
                    }
                    "remove" => {
                        let who = other()?;
                        ensure!(owner && who != me, "Permission denied");
                        self.db.execute(
                            "DELETE FROM members WHERE room=? AND uid=?",
                            [room.as_str(), who],
                        )?;
                        let removed: Vec<String> = self
                            .clients
                            .iter()
                            .filter(|(_, c)| c.user == who && c.room == room)
                            .map(|(k, _)| k.clone())
                            .collect();
                        for k in removed {
                            self.leave(&k)?;
                            self.clients[&k].send("left", V::Null);
                            self.account(&k)?;
                        }
                        for sql in [
                            "DELETE FROM votes WHERE room=? AND uid=?",
                            "DELETE FROM muted WHERE room=? AND uid=?",
                            "DELETE FROM progress WHERE room=? AND uid=?",
                        ] {
                            self.db.execute(sql, [room.as_str(), who])?;
                        }
                        self.join(id, &room)?;
                    }
                    "messages" => {
                        return Ok(
                            json!({"messages":self.messages(&room,a["after"].as_i64().unwrap_or_default())?}),
                        )
                    }
                    "chat" | "react" | "typing" => self.post(id, &a)?,
                    "transfer" => {
                        let to = other()?;
                        ensure!(
                            (lead || owner) && self.clients.get(to).is_some_and(|c| c.room == room),
                            "Permission denied"
                        );
                        self.rooms.get_mut(&room).unwrap().leader = to.into();
                        self.sync(&room)
                    }
                    "settings" => {
                        ensure!(lead, "Permission denied");
                        let (shared, wait) = (a["shared"] == true, a["wait"] == true);
                        self.db.execute(
                            "UPDATE rooms SET shared=?,wait=? WHERE id=?",
                            params![shared, wait, room],
                        )?;
                        let p = self.rooms.get_mut(&room).unwrap();
                        p.shared = shared;
                        p.wait = wait;
                        self.sync(&room)
                    }
                    "queue" => {
                        let m = media(&a["media"])?;
                        let queued = (a["remove"] != true).then(wall);
                        if queued.is_none() {
                            self.db.execute(
                                "DELETE FROM votes WHERE room=? AND key=?",
                                params![room, m["key"].as_str()],
                            )?;
                        }
                        self.db.execute("INSERT INTO media(room,key,info,queued) VALUES(?,?,?,?) ON CONFLICT(room,key) DO UPDATE SET queued=excluded.queued",params![room,m["key"].as_str(),m.to_string(),queued])?;
                        self.shelf(&room)?;
                    }
                    "source" | "control" => {
                        let change = kind == "source";
                        ensure!(lead || (!change && p.shared), "Permission denied");
                        let m = if change {
                            media(&a["media"])?
                        } else {
                            ensure!(
                                p.state["media"]["key"].is_string()
                                    && p.state["media"]["key"] == a["key"],
                                "Player changed"
                            );
                            p.state["media"].clone()
                        };
                        let key = field(&m, "key", 1024)?;
                        let pos = a["position"]
                            .as_f64()
                            .filter(|v| (0.0..1e8).contains(v))
                            .context("Invalid position")?;
                        let rate = a["rate"]
                            .as_f64()
                            .filter(|v| (0.1..=16.).contains(v))
                            .context("Invalid rate")?;
                        let play = a["playing"] == true;
                        let schedule =
                            !change && play && p.state["playing"] != true && a["schedule"] == true;
                        let delay = if schedule {
                            self.clients
                                .values()
                                .filter(|c| c.room == room)
                                .filter_map(|c| c.latency)
                                .max()
                                .unwrap_or(0)
                                .clamp(30, 600) as i64
                                + 150
                        } else {
                            0
                        };
                        if change {
                            self.save(&room)?;
                            for c in self.clients.values_mut().filter(|c| c.room == room) {
                                c.drift = None;
                                c.sample.duration = None;
                                c.sample.position = None;
                                c.sample.live = false;
                                c.status = "loading".into();
                                c.since = now
                            }
                            if self.preferences(&room)?["days"] != -1 {
                                self.db.execute(
                                    "UPDATE media SET queued=NULL WHERE room=? AND key=?",
                                    [room.as_str(), key],
                                )?;
                                self.db.execute(
                                    "DELETE FROM votes WHERE room=? AND key=?",
                                    [room.as_str(), key],
                                )?;
                            }
                        }
                        let live = if change {
                            a["live"] == true
                        } else {
                            self.rooms[&room].state["live"] == true
                        };
                        let who = self.clients[id].name.clone();
                        let prev = &self.rooms[&room].state;
                        let what = if change {
                            "changed the title"
                        } else if prev["playing"] != play {
                            if play {
                                "played"
                            } else {
                                "paused"
                            }
                        } else {
                            "moved playback"
                        };
                        self.announce(&room, &who, what);
                        let p = self.rooms.get_mut(&room).unwrap();
                        p.state = json!({"media":m,"rate":rate,"position":pos,"playing":play,"live":live});
                        // Native video events have already happened. Bound compensation for transit.
                        let age = (now
                            - a["sentAt"].as_i64().unwrap_or(now).clamp(now - 1000, now))
                        .max(0);
                        p.at = if delay > 0 {
                            now + delay
                        } else if play && !change {
                            now - age
                        } else {
                            now
                        };
                        self.save(&room)?;
                        if change {
                            self.shelf(&room)?
                        }
                        self.sync(&room)
                    }
                    "sample" => {
                        if peer.status == "ready"
                            && p.state["media"]["key"].is_string()
                            && p.state["media"]["key"] == a["key"]
                        {
                            let c = self.clients.get_mut(id).unwrap();
                            c.sample.duration =
                                a["duration"].as_f64().filter(|v| (1.0..1e8).contains(v));
                            c.sample.live = a["live"] == true;
                            c.sample.edge =
                                a["edge"].as_f64().filter(|n| (0.0..86400.).contains(n));
                            c.sample.position =
                                a["position"].as_f64().filter(|v| (0.0..1e8).contains(v));
                            c.drift = a["drift"]
                                .as_i64()
                                .filter(|n| (-86400000..=86400000).contains(n))
                                .map(|n| (n, now));
                        }
                    }
                    "ready" => {
                        let state = field(&a, "status", 16)?;
                        ensure!(
                            matches!(
                                state,
                                "idle"
                                    | "loading"
                                    | "ad"
                                    | "buffering"
                                    | "ready"
                                    | "edition"
                                    | "blocked"
                                    | "missing"
                            ),
                            "Invalid status"
                        );
                        if a["key"] == p.state["media"]["key"] && state != peer.status {
                            let c = self.clients.get_mut(id).unwrap();
                            c.status = state.to_owned();
                            c.drift = None;
                            c.since = now;
                            self.sync(&room);
                        }
                    }
                    "call" => {
                        self.clients.get_mut(id).unwrap().call = a["on"] == true;
                        self.sync(&room)
                    }
                    "signal" => {
                        let to = self.clients.get(field(&a, "to", 60)?).context("No peer")?;
                        ensure!(peer.call && to.room == room && to.call, "Permission denied");
                        ensure!(
                            a["data"].as_object().is_some()
                                && matches!(a["data"]["type"].as_str(), Some("offer" | "answer"))
                                && a["data"]["sdp"].as_str().is_some_and(|x| x.len() < 20000),
                            "Invalid call"
                        );
                        to.send("signal", json!({"from":id,"data":a["data"]}))
                    }
                    _ => bail!("Unknown command"),
                }
            }
        }
        Ok(json!({}))
    }
    pub fn tick(&mut self) -> Result<()> {
        let now = self.now();
        self.invites.retain(|_, i| i.expires > now);
        self.check_security()?;
        if now - self.last_prune > 60000 {
            expire_chat(&self.db)?;
            self.last_prune = now;
        }
        for c in self.clients.values_mut() {
            if c.status == "loading" && now - c.since > 20000 {
                c.status = "missing".into()
            }
        }
        for id in self.rooms.keys().cloned().collect::<Vec<_>>() {
            self.sync(&id);
            if !self.rooms[&id].state.is_null() && now - self.rooms[&id].saved >= 10000 {
                self.save(&id)?;
                self.shelf(&id)?
            }
        }
        Ok(())
    }
    pub fn flush(&mut self) -> Result<()> {
        for id in self.rooms.keys().cloned().collect::<Vec<_>>() {
            self.save(&id)?;
        }
        Ok(())
    }
}
