use super::*;
#[derive(Default)]
pub(super) struct Sample {
    pub duration: Option<f64>,
    pub live: bool,
    pub edge: Option<f64>,
    pub position: Option<f64>,
    pub last_chat: i64,
    pub last_effect: i64,
    pub last_typing: i64,
}
impl Hub {
    pub(super) fn preferences(&self, room: &str) -> Result<V> {
        let mut rules=self.db.query_row("SELECT chat,reactions,locked,slow,days FROM rules WHERE room=?",[room],|r|Ok(json!({"chat":r.get::<_,bool>(0)?,"reactions":r.get::<_,bool>(1)?,"locked":r.get::<_,bool>(2)?,"slow":r.get::<_,i64>(3)?,"days":r.get::<_,i64>(4)?}))).optional()?.unwrap_or_else(||json!({"chat":true,"reactions":true,"locked":false,"slow":0,"days":0}));
        rules["muted"] = json!(self
            .db
            .prepare("SELECT uid FROM muted WHERE room=?")?
            .query_map([room], |r| r.get::<_, String>(0))?
            .collect::<rusqlite::Result<Vec<_>>>()?);
        Ok(rules)
    }
    pub(super) fn announce(&self, room: &str, who: &str, event: &str) {
        self.broadcast(
            room,
            "activity",
            json!({"kind":"event","name":who,"text":event}),
        )
    }
    pub(super) fn announce_room(&self, room: &str) -> Result<()> {
        let p = &self.rooms[room];
        let roster=rows(&self.db,"SELECT u.id,u.name,coalesce(p.avatar,0) AS avatar,coalesce(p.color,0) AS color FROM members m JOIN users u ON m.uid=u.id LEFT JOIN profiles p ON p.uid=u.id WHERE m.room=?",[room])?;
        self.broadcast(room,"joined",json!({"id":room,"name":p.name,"owner":p.owner,"roster":roster,"rules":self.preferences(room)?}));
        Ok(())
    }
    pub(super) fn update_profile(&mut self, id: &str, a: &V) -> Result<()> {
        let uid = self.clients[id].user.clone();
        let name = field(a, "name", 32)?;
        ensure!(
            name.chars()
                .all(|c| !c.is_control()
                    && !matches!(c,'\u{202a}'..='\u{202e}'|'\u{2066}'..='\u{2069}')),
            "Choose a plain display name"
        );
        let avatar = a["avatar"]
            .as_u64()
            .filter(|n| *n < 9)
            .context("Choose an avatar")?;
        let color = a["color"]
            .as_u64()
            .filter(|n| *n < 6)
            .context("Choose a color")?;
        let tr = self.db.transaction()?;
        tr.execute("UPDATE users SET name=? WHERE id=?", params![name, uid])?;
        tr.execute(
            "INSERT OR REPLACE INTO profiles VALUES(?,?,?)",
            params![uid, avatar, color],
        )?;
        tr.commit()?;
        for c in self.clients.values_mut().filter(|c| c.user == uid) {
            c.name = name.into()
        }
        for (sid, c) in &self.clients {
            if c.user == uid {
                self.account(sid)?;
                if !c.room.is_empty() {
                    self.announce_room(&c.room)?;
                }
            }
        }
        Ok(())
    }
    pub(super) fn rules_action(&mut self, id: &str, a: &V) -> Result<()> {
        let c = &self.clients[id];
        let room = c.room.clone();
        ensure!(
            self.rooms[&room].owner == c.user,
            "Only the room owner can moderate"
        );
        if a["type"] == "mute" {
            let who = field(a, "id", 64)?;
            ensure!(
                who != c.user
                    && self.db.query_row(
                        "SELECT EXISTS(SELECT 1 FROM members WHERE room=? AND uid=?)",
                        [&room, who],
                        |r| r.get::<_, bool>(0)
                    )?,
                "Select a guest"
            );
            if a["on"] == true {
                self.db
                    .execute("INSERT OR IGNORE INTO muted VALUES(?,?)", [&room, who])?;
            } else {
                self.db
                    .execute("DELETE FROM muted WHERE room=? AND uid=?", [&room, who])?;
            }
        } else {
            let p = self.preferences(&room)?;
            let flag = |k: &str| a[k].as_bool().unwrap_or(p[k] == true);
            let slow = a["slow"].as_i64().unwrap_or(p["slow"].as_i64().unwrap());
            let days = a["days"].as_i64().unwrap_or(p["days"].as_i64().unwrap());
            ensure!(
                matches!(days, -1 | 0 | 1 | 7 | 30) && matches!(slow, 0 | 5 | 15 | 30),
                "Invalid retention or slow mode"
            );
            self.db.execute(
                "INSERT OR REPLACE INTO rules VALUES(?,?,?,?,?,?)",
                params![
                    room,
                    flag("chat"),
                    flag("reactions"),
                    flag("locked"),
                    slow,
                    days
                ],
            )?;
            if flag("locked") {
                self.invites.retain(|_, i| i.room.as_ref() != Some(&room));
                self.pending
                    .retain(|_, r| self.invites.contains_key(&r.code));
            }
            expire_chat(&self.db)?;
            if p["days"] == -1 && days != -1 {
                let active = self.rooms.get_mut(&room).unwrap();
                active.state = V::Null;
                for viewer in self.clients.values_mut().filter(|c| c.room == room) {
                    viewer.status = "idle".into();
                    viewer.sample = Sample::default();
                }
                self.sync(&room);
            }
            self.shelf(&room)?;
        }
        self.announce_room(&room)?;
        Ok(())
    }
    pub(super) fn post(&mut self, id: &str, a: &V) -> Result<()> {
        let now = self.now();
        let room = self.clients[id].room.clone();
        let cfg = self.preferences(&room)?;
        let c = self.clients.get_mut(id).unwrap();
        let user = c.user.clone();
        ensure!(
            !cfg["muted"].as_array().unwrap().iter().any(|v| v == &user),
            "The host has muted you"
        );
        if a["type"] == "react" || a["type"] == "typing" {
            let typing = a["type"] == "typing";
            let last = if typing {
                &mut c.sample.last_typing
            } else {
                &mut c.sample.last_effect
            };
            ensure!(*last == 0 || now - *last >= 250, "Please slow down");
            *last = now;
            ensure!(
                cfg[if typing { "chat" } else { "reactions" }] == true,
                "Disabled in this room"
            );
            let value = if typing { "" } else { field(a, "text", 16)? };
            let data = json!({"kind":if typing{"typing"}else{"reaction"},"name":c.name,"uid":user,"text":value});
            self.broadcast(&room, "activity", data);
            return Ok(());
        }
        ensure!(cfg["chat"] == true, "Chat is off");
        let wait = cfg["slow"].as_i64().unwrap_or_default() * 1000;
        ensure!(
            c.sample.last_chat == 0 || now - c.sample.last_chat >= wait,
            "Slow mode is active. Wait before posting again."
        );
        let body = field(a, "body", 2000)?;
        let reply = a["reply"].as_i64().filter(|n| *n != 0);
        let spoiler = a["spoiler"] == true;
        let sticker = a["sticker"].as_u64().filter(|n| *n < 6);
        let content = json!({"body":body,"reply":reply,"spoiler":spoiler,"sticker":sticker});
        let ephemeral = cfg["days"] == -1;
        let at = wall();
        let mid = if ephemeral {
            self.temp_id -= 1;
            self.temp_id
        } else {
            let blob = crate::guard::dpapi(content.to_string().as_bytes(), true)?;
            self.db.execute(
                "INSERT INTO messages(room,uid,body,at) VALUES(?,?,?,?)",
                params![room, user, blob.as_slice(), at],
            )?;
            self.db.last_insert_rowid()
        };
        c.sample.last_chat = now;
        let data = json!({"id":mid,"uid":user,"body":body,"name":c.name,"at":at,"reply":reply,"spoiler":spoiler,"sticker":sticker,"private":ephemeral});
        self.broadcast(&room, "message", data);
        Ok(())
    }
    pub(super) fn messages(&self, room: &str, after: i64) -> Result<Vec<V>> {
        if self.preferences(room)?["days"] == -1 {
            return Ok(vec![]);
        }
        let mut st=self.db.prepare_cached("SELECT m.id,u.name,m.body,m.at,m.uid FROM messages m JOIN users u ON u.id=m.uid WHERE m.room=? AND m.id>? ORDER BY m.id LIMIT 200")?;
        let mut rows = st.query(params![room, after])?;
        let mut out = vec![];
        while let Some(r) = rows.next()? {
            let raw: Vec<u8> = r.get(2)?;
            let mut entry: V = serde_json::from_slice(&crate::guard::dpapi(&raw, false)?)?;
            entry["id"] = json!(r.get::<_, i64>(0)?);
            entry["name"] = json!(r.get::<_, String>(1)?);
            entry["at"] = json!(r.get::<_, i64>(3)?);
            entry["uid"] = json!(r.get::<_, String>(4)?);
            out.push(entry);
        }
        Ok(out)
    }
}
