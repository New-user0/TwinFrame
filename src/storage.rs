use anyhow::{ensure, Context, Result};
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use rand::{rngs::OsRng, RngCore};
use rusqlite::{types::ValueRef, Connection, Params};
use serde_json::{json, Value as V};
use sha2::{Digest, Sha256};
use std::{
    path::Path,
    time::{SystemTime, UNIX_EPOCH},
};
use url::Url;

pub fn uid() -> String {
    let mut bytes = [0; 18];
    OsRng.fill_bytes(&mut bytes);
    URL_SAFE_NO_PAD.encode(bytes)
}
pub fn digest(s: &str) -> String {
    format!("{:x}", Sha256::digest(s.as_bytes()))
}
pub fn wall() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as i64
}
pub fn database(path: &Path) -> Result<Connection> {
    let db = Connection::open(path).context("Open watchparty.db")?;
    db.execute_batch("PRAGMA trusted_schema=OFF; PRAGMA secure_delete=ON; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=3000; PRAGMA journal_mode=WAL;")?;
    match db.query_row("PRAGMA user_version", [], |r| r.get::<_, i32>(0))? {
        0 => db.execute_batch(include_str!("schema.sql"))?,
        1 => (),
        _ => anyhow::bail!("Unsupported database version"),
    }
    db.execute_batch("PRAGMA trusted_schema=OFF;
      CREATE TABLE IF NOT EXISTS rules(room TEXT PRIMARY KEY, chat INTEGER DEFAULT 1, reactions INTEGER DEFAULT 1, locked INTEGER DEFAULT 0, slow INTEGER DEFAULT 0, days INTEGER DEFAULT 0);
      CREATE TABLE IF NOT EXISTS profiles(uid TEXT PRIMARY KEY, avatar INTEGER, color INTEGER);
      CREATE TABLE IF NOT EXISTS muted(room TEXT,uid TEXT,PRIMARY KEY(room,uid));
      CREATE TABLE IF NOT EXISTS votes(room TEXT,key TEXT,uid TEXT,PRIMARY KEY(room,key,uid));
      CREATE TABLE IF NOT EXISTS progress(room TEXT,key TEXT,uid TEXT,pos REAL,PRIMARY KEY(room,key,uid));
      CREATE TABLE IF NOT EXISTS trust(device TEXT PRIMARY KEY REFERENCES devices(id) ON DELETE CASCADE,until_ms INTEGER NOT NULL,scope INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS blocked(fingerprint TEXT PRIMARY KEY, label TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS audit(id INTEGER PRIMARY KEY, at INTEGER NOT NULL,event TEXT NOT NULL);
      DELETE FROM devices WHERE id NOT IN (SELECT device FROM trust);")?;
    // Upgrade existing message bodies in one transaction, keeping IDs and membership.
    let tr = db.unchecked_transaction()?;
    {
        let mut read = tr.prepare("SELECT id,body FROM messages WHERE typeof(body)='text'")?;
        for row in read.query_map([], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?)))? {
            let (id, body) = row?;
            let sealed = crate::guard::dpapi(
                serde_json::to_string(&json!({"body":body}))?.as_bytes(),
                true,
            )?;
            tr.execute(
                "UPDATE messages SET body=? WHERE id=?",
                rusqlite::params![sealed.as_slice(), id],
            )?;
        }
    }
    tr.commit()?;
    expire_chat(&db)?;
    Ok(db)
}
pub fn expire_chat(db: &Connection) -> Result<()> {
    let tx = db.unchecked_transaction()?;
    // A retained queue entry is an explicit selection, independent of its watched time.
    tx.execute("UPDATE rooms SET current=NULL WHERE id IN (SELECT room FROM media JOIN rules USING(room) WHERE days>0 AND watched<?-days*86400000 AND json_extract(rooms.current,'$.media.key')=media.key) AND json_valid(current)",[wall()])?;
    tx.execute("DELETE FROM progress WHERE EXISTS(SELECT 1 FROM media JOIN rules USING(room) WHERE media.room=progress.room AND media.key=progress.key AND days>0 AND watched<?-days*86400000)",[wall()])?;
    tx.execute("UPDATE media SET watched=NULL, position=NULL WHERE EXISTS(SELECT 1 FROM rules WHERE rules.room=media.room AND days>0 AND watched<?-days*86400000)",[wall()])?;
    tx.execute(
        "DELETE FROM media WHERE watched IS NULL AND queued IS NULL",
        [],
    )?;
    tx.execute("DELETE FROM messages WHERE EXISTS(SELECT 1 FROM rules WHERE rules.room=messages.room AND days>0 AND messages.at<?-days*86400000)",[wall()])?;
    tx.commit()?;
    Ok(())
}
pub fn snapshot(db: &Connection, path: &Path) -> Result<()> {
    ensure!(!path.exists(), "Choose a new backup file");
    db.backup(rusqlite::DatabaseName::Main, path, None)?;
    Ok(())
}
pub fn restore(home: &Path, src: &Path) -> Result<()> {
    let source = Connection::open_with_flags(src, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY)?;
    source.execute_batch("PRAGMA trusted_schema=OFF; PRAGMA query_only=ON;")?;
    ensure!(
        source.query_row("PRAGMA integrity_check", [], |r| r.get::<_, String>(0))? == "ok"
            && source.query_row("PRAGMA user_version", [], |r| r.get::<_, i32>(0))? == 1,
        "Invalid backup"
    );
    ensure!(source.query_row("SELECT count(*) FROM sqlite_schema WHERE type='table' AND name IN ('users','members','devices','rooms','messages','media')",[],|r|r.get::<_,u32>(0))?==6,"Invalid backup tables");
    ensure!(
        !source.query_row(
            "SELECT EXISTS(SELECT 1 FROM sqlite_schema WHERE type IN ('view','trigger'))",
            [],
            |r| r.get::<_, bool>(0)
        )?,
        "Unsupported backup schema"
    );
    let dest = home.join("watchparty.db");
    ensure!(
        dest.canonicalize().ok() != src.canonicalize().ok(),
        "Choose a backup, not the live database"
    );
    let existed = dest.exists();
    let mut db = database(&dest)?;
    if existed {
        snapshot(&db, &home.join(format!("before-restore-{}.db", wall())))?;
    }
    let backup = rusqlite::backup::Backup::new(&source, &mut db)?;
    backup.run_to_completion(128, std::time::Duration::from_millis(10), None)?;
    drop(backup);
    // A history restore must not re-authorize devices from a previous backup.
    db.execute_batch("PRAGMA trusted_schema=OFF; DELETE FROM devices;")?;
    Ok(())
}
pub fn rows(db: &Connection, sql: &str, p: impl Params) -> Result<Vec<V>> {
    let mut st = db.prepare_cached(sql)?;
    let mut it = st.query(p)?;
    let mut result = Vec::new();
    while let Some(row) = it.next()? {
        let mut obj = json!({});
        for (i, col) in row.as_ref().column_names().iter().enumerate() {
            obj[*col] = match row.get_ref(i)? {
                ValueRef::Integer(n) => json!(n),
                ValueRef::Real(x) => json!(x),
                ValueRef::Text(b) => json!(String::from_utf8_lossy(b)),
                _ => V::Null,
            };
        }
        result.push(obj);
    }
    Ok(result)
}
pub fn field<'a>(v: &'a V, k: &str, max: usize) -> Result<&'a str> {
    let s = v[k].as_str().unwrap_or("").trim();
    ensure!(
        !s.is_empty()
            && s.len() <= max * 4
            && s.encode_utf16().count() <= max
            && plain_text(s, k == "body"),
        "Invalid {k}"
    );
    Ok(s)
}
fn plain_text(text: &str, multiline: bool) -> bool {
    text.chars().all(|c| {
        (!c.is_control() || multiline && matches!(c, '\n' | '\r' | '\t'))
            && !matches!(c,'\u{202a}'..='\u{202e}'|'\u{2066}'..='\u{2069}')
    })
}
// Keep all patterns fixed and compile them once. Never evaluate expressions from a room.
macro_rules! pattern {
    ($re:literal) => {{
        static RE: std::sync::LazyLock<regex::Regex> =
            std::sync::LazyLock::new(|| regex::Regex::new($re).unwrap());
        &*RE
    }};
}
pub fn media(v: &V) -> Result<V> {
    let site = field(v, "site", 12)?;
    let key = field(v, "key", 1024)?;
    let mut title = v["title"].as_str().context("Invalid title")?;
    let link = v["url"].as_str().context("Invalid URL")?;
    let id = key
        .strip_prefix(&format!("{site}:"))
        .context("Invalid key")?;
    ensure!(
        link.len() <= 1500
            && title.len() <= 720
            && title.encode_utf16().count() <= 180
            && plain_text(title, false),
        "Unsupported media"
    );
    if site == "file" {
        ensure!(
            link.is_empty() && pattern!(r"^[0-9]{1,16}-[a-f0-9]{64}$").is_match(id),
            "Invalid local video"
        );
        // Hide legacy file names even when replaying a saved room.
        if !pattern!(r"^Local video [1-9][0-9]{0,2}$").is_match(title) {
            title = "Local video";
        }
    } else if site == "html5" {
        ensure!(
            link.is_empty() && pattern!(r"^[a-z0-9.-]{1,253}:[0-9]{1,10}$").is_match(id),
            "Invalid video ID"
        );
    } else {
        let u = Url::parse(link)?;
        ensure!(
            u.scheme() == "https"
                && u.as_str() == link
                && u.username().is_empty()
                && u.password().is_none()
                && u.port().is_none()
                && u.fragment().is_none(),
            "Invalid URL"
        );
        let host = u.host_str().context("Missing host")?;
        let path = u.path();
        let valid = match site {
            "netflix" => {
                matches!(host, "netflix.com" | "www.netflix.com")
                    && pattern!(r"^[0-9]{1,25}$").is_match(id)
                    && path == format!("/watch/{id}")
                    && u.query().is_none()
            }
            "youtube" => {
                matches!(host, "youtube.com" | "www.youtube.com" | "m.youtube.com")
                    && path == "/watch"
                    && u.query().is_some_and(|q| {
                        pattern!(r"^v=([a-zA-Z0-9_-]{6,25})(&list=[A-Za-z0-9_-]{1,100})?$")
                            .captures(q)
                            .is_some_and(|c| &c[1] == id)
                    })
            }
            "prime" => {
                pattern!(r"^[a-zA-Z0-9]{8,32}$").is_match(id)
                    && u.query().is_none()
                    && match host {
                        "primevideo.com" | "www.primevideo.com" => path == format!("/detail/{id}"),
                        "www.amazon.com" | "www.amazon.in" | "www.amazon.co.uk" => {
                            path == format!("/gp/video/detail/{id}")
                        }
                        _ => false,
                    }
            }
            "hotstar" | "sony" => {
                (if site == "sony" {
                    matches!(host, "sonyliv.com" | "www.sonyliv.com")
                } else {
                    matches!(
                        host,
                        "hotstar.com" | "www.hotstar.com" | "www.jiohotstar.com" | "jiohotstar.com"
                    )
                }) && u.query().is_none()
                    && path.len() <= 1400
                    && pattern!(r"^/[a-zA-Z0-9_%./-]+$").is_match(path)
                    && pattern!(r"/(shows|tv|movies|sports|clips|watch|episodes|videos|series)/")
                        .is_match(path)
                    && pattern!(r"[0-9]{6,}")
                        .find_iter(path)
                        .last()
                        .is_some_and(|x| x.as_str() == id)
            }
            _ => false,
        };
        ensure!(valid, "Unsupported media URL");
    }
    Ok(json!({"key":key,"site":site,"title":title,"url":link}))
}
