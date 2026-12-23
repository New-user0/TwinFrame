use super::*;
pub const PAIR_MS: i64 = 300_000;
pub const SESSION_MS: i64 = 8 * 3600_000;
pub const TRUST_MS: i64 = 30 * 24 * 3600_000;
pub struct Pending {
    pub name: String,
    pub role: &'static str,
    pub fingerprint: String,
    pub code: String,
    pub expires: i64,
    pub approved: bool,
}
impl Hub {
    pub fn pending_count(&self) -> usize {
        self.pending.values().filter(|p| !p.approved).count()
    }
    pub fn begin_guest_timer(&mut self) {
        self.last_guest = self.now();
    }
    pub fn audit(&self, event: &str) {
        if self
            .db
            .execute(
                "INSERT INTO audit(at,event) VALUES(?,?)",
                params![wall(), event],
            )
            .is_ok()
        {
            let _ = self.db.execute(
                "DELETE FROM audit WHERE id <= (SELECT max(id)-300 FROM audit)",
                [],
            );
        }
    }
    pub fn request(&mut self, id: &str, auth: &V, remote: bool, key: &str) -> Result<bool> {
        ensure!(
            !remote || self.guest_endpoint.is_some(),
            "Internet access closed"
        );
        ensure!(
            !self.db.query_row(
                "SELECT EXISTS(SELECT 1 FROM blocked WHERE fingerprint=?)",
                [key],
                |r| r.get::<_, bool>(0)
            )?,
            "Device blocked"
        );
        if auth["device"].is_string() {
            return Ok(false);
        }
        let code = field(auth, "code", 80)?;
        let name = field(auth, "name", 32)?;
        ensure!(
            name.chars()
                .all(|c| !c.is_control()
                    && !matches!(c,'\u{202a}'..='\u{202e}'|'\u{2066}'..='\u{2069}')),
            "Choose a plain display name"
        );
        let i = self
            .invites
            .get(code)
            .filter(|i| i.expires > self.now() && i.remote == remote && (!remote || !i.admin))
            .context("Code expired, already used or invalid for this connection.")?;
        ensure!(
            self.pending.len() < 12
                && !self
                    .pending
                    .values()
                    .any(|p| p.code == code || p.fingerprint == key),
            "A request is already waiting or the queue is full"
        );
        let host = i.admin
            || i.user.as_ref().is_some_and(|u| {
                self.db
                    .query_row("SELECT admin FROM users WHERE id=?", [u], |r| {
                        r.get::<_, bool>(0)
                    })
                    .unwrap_or(false)
            });
        ensure!(!remote || !host, "Private host pairing only");
        let role = if host {
            "Host access"
        } else if i.user.is_some() {
            "Additional device"
        } else if remote {
            "Internet guest"
        } else {
            "Private guest"
        };
        self.invite_status(i, name, "Waiting for approval");
        self.pending.insert(
            id.into(),
            Pending {
                name: name.into(),
                role,
                code: code.into(),
                fingerprint: key.into(),
                approved: false,
                expires: i.expires.min(self.now() + 120000),
            },
        );
        self.audit("Device approval requested");
        Ok(true)
    }
    pub fn decide(&mut self, id: &str, allow: bool) -> Result<()> {
        let now = self.now();
        let p = self.pending.get_mut(id).context("Request closed")?;
        ensure!(p.expires > now, "Request expired");
        if allow {
            p.approved = true;
            self.audit("Device approved")
        } else {
            self.cancel_request(id);
            self.audit("Device denied")
        }
        Ok(())
    }
    pub fn cancel_request(&mut self, id: &str) {
        if let Some(p) = self.pending.remove(id) {
            if let Some(invite) = self.invites.remove(&p.code) {
                self.invite_status(&invite, &p.name, "Closed")
            }
        }
    }
    pub fn waiting(&self, id: &str) -> Result<bool> {
        let p = self.pending.get(id).context("Approval denied or expired")?;
        ensure!(
            self.invites.contains_key(&p.code) && p.expires > self.now(),
            "Invitation withdrawn or expired"
        );
        Ok(!p.approved)
    }
    pub fn invalidate(&mut self, tag: &str) {
        self.invites.retain(|_, i| i.tag != tag);
        self.pending
            .retain(|_, p| self.invites.contains_key(&p.code));
        self.audit("Invitation revoked");
    }
    pub fn end_session(&mut self, id: &str) {
        if let Some(c) = self.clients.get(id) {
            let _ = c.tx.try_send("41".into());
        }
        self.disconnect(id);
    }
    pub fn revoke_device(&mut self, id: &str, block: bool) -> Result<()> {
        let tx = self.db.transaction()?;
        let blocked = if block {
            tx.query_row("SELECT secret FROM devices WHERE id=?", [id], |r| {
                r.get::<_, String>(0)
            })
            .optional()?
        } else {
            None
        };
        if block {
            tx.execute(
                "INSERT OR REPLACE INTO blocked SELECT secret,label FROM devices WHERE id=?",
                [id],
            )?;
        }
        tx.execute("DELETE FROM devices WHERE id=?", [id])?;
        tx.commit()?;
        if let Some(key) = blocked {
            self.pending.retain(|_, p| p.fingerprint != key);
        }
        let list: Vec<_> = self
            .clients
            .iter()
            .filter(|(_, p)| p.device == id)
            .map(|(s, _)| s.clone())
            .collect();
        for s in list {
            self.end_session(&s)
        }
        self.invites.retain(|_, i| i.issuer.as_deref() != Some(id));
        self.pending
            .retain(|_, p| self.invites.contains_key(&p.code));
        self.audit(if block {
            "Device blocked"
        } else {
            "Device revoked"
        });
        Ok(())
    }
    pub fn unblock(&self, fingerprint: &str) -> Result<()> {
        self.db
            .execute("DELETE FROM blocked WHERE fingerprint=?", [fingerprint])?;
        self.audit("Block removed. New pairing required");
        Ok(())
    }
    pub fn signout_all(&mut self) -> Result<()> {
        self.invites.clear();
        self.pending.clear();
        let ids: Vec<_> = self.clients.keys().cloned().collect();
        for id in ids {
            self.end_session(&id);
        }
        self.db.execute("DELETE FROM devices", [])?;
        self.audit("All devices signed out");
        Ok(())
    }
    pub fn revoke_all_invites(&mut self) {
        self.invites.clear();
        self.pending.clear();
        self.audit("All invitations withdrawn")
    }
    pub fn dashboard(&self) -> Result<V> {
        let pending:Vec<_>=self.pending.iter().filter(|(_,p)|!p.approved).map(|(id,p)|
            json!({"id":id,"name":p.name,"role":p.role,"seconds":(p.expires-self.now()).max(0)/1000})).collect();
        let invites:Vec<_>=self.invites.values().map(|i|json!({"id":i.tag,"kind":if i.admin{"Host pairing"}else if i.user.is_some(){"Device pairing"}else if i.remote{"Internet invite"}else{"Private invite"},"seconds":(i.expires-self.now()).max(0)/1000})).collect();
        let sessions:Vec<_>=self.clients.iter().map(|(id,c)|json!({"id":id,"name":c.name,"route":c.route,"device":c.device,"seconds":(c.expires-self.now()).max(0)/1000})).collect();
        Ok(
            json!({"pending":pending,"invites":invites,"sessions":sessions,
          "devices":rows(&self.db,"SELECT d.id,d.label,t.until_ms,u.admin FROM devices d JOIN trust t ON t.device=d.id JOIN users u ON u.id=d.uid ORDER BY until_ms DESC",[])?,
          "blocked":rows(&self.db,"SELECT fingerprint AS id,label FROM blocked",[])?,
          "events":rows(&self.db,"SELECT at,event FROM audit ORDER BY id DESC LIMIT 40",[])?}),
        )
    }
    pub fn check_security(&mut self) -> Result<()> {
        let now = self.now();
        let pending: Vec<_> = self
            .pending
            .iter()
            .filter(|(_, p)| p.expires <= now || !self.invites.contains_key(&p.code))
            .map(|(k, _)| k.clone())
            .collect();
        for id in pending {
            self.cancel_request(&id);
            self.audit("Pairing request expired");
        }
        let expired: Vec<_> = self
            .clients
            .iter()
            .filter(|(_, c)| c.expires <= now)
            .map(|(k, _)| k.clone())
            .collect();
        for id in expired {
            self.end_session(&id);
            self.audit("Session expired");
        }
        self.db.execute(
            "DELETE FROM devices WHERE id IN(SELECT device FROM trust WHERE until_ms<=?)",
            [now],
        )?;
        if self.clients.values().any(|c| c.remote) {
            self.last_guest = now
        }
        Ok(())
    }
    pub fn guest_idle(&self, minutes: u32) -> bool {
        !self.clients.values().any(|c| c.remote)
            && self.now() - self.last_guest >= i64::from(minutes.clamp(1, 120)) * 60_000
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn approval_revocation_and_expiry() -> Result<()> {
        let mut hub = Hub::new(Path::new(":memory:"))?;
        let key = uid();
        let id = uid();
        let auth = json!({"name":"Guest","code":hub.bootstrap()});
        hub.request(&id, &auth, false, &key)?;
        assert!(hub.waiting(&id)?);
        let tag = hub.dashboard()?["invites"][0]["id"]
            .as_str()
            .unwrap()
            .to_string();
        hub.invalidate(&tag);
        assert_eq!(hub.pending_count(), 0);
        let auth = json!({"name":"Host","code":hub.bootstrap()});
        hub.request(&id, &auth, false, &key)?;
        hub.epoch += 120001;
        hub.tick()?;
        assert_eq!(hub.pending_count(), 0);
        assert!(hub.invites.is_empty());
        hub.begin_guest_timer();
        assert!(!hub.guest_idle(1));
        hub.epoch += 60001;
        assert!(hub.guest_idle(1));
        for block in [true, false] {
            let auth = json!({"name":"Owner","code":hub.bootstrap()});
            hub.request(&id, &auth, false, &key)?;
            hub.decide(&id, true)?;
            let (tx, _rx) = tokio::sync::mpsc::channel(10);
            hub.login(&id, &auth, tx, false, &key)?;
            let device = hub.clients[&id].device.clone();
            if block {
                hub.revoke_device(&device, true)?;
                assert_eq!(hub.dashboard()?["blocked"][0]["id"], key);
                hub.unblock(&key)?;
            } else {
                hub.epoch += SESSION_MS + 1;
                hub.tick()?;
                assert_eq!(hub.online(), 0);
                assert_eq!(hub.dashboard()?["devices"].as_array().unwrap().len(), 1);
                hub.epoch += TRUST_MS;
                hub.tick()?;
            }
            assert_eq!(hub.online(), 0);
            assert_eq!(hub.dashboard()?["devices"], json!([]));
        }
        for _ in 0..310 {
            hub.audit("test");
        }
        assert_eq!(
            hub.db
                .query_row("SELECT count(*) FROM audit", [], |r| r.get::<_, i32>(0))?,
            300
        );
        Ok(())
    }
}
