//! Device Inventory (module 3, v0.6.0): a lasting record of every device that
//! Network Discovery found, built only from finished scans.
//!
//! Rules, so nothing is claimed that the scans do not show:
//! - A record belongs to one network (matched by subnet, else by the scanned
//!   range). The same device on two networks has two records.
//! - A device is matched to its record by MAC address when both have one,
//!   otherwise by IP address on the same network, unless the two MAC
//!   addresses differ. Matched by IP only is shown as such.
//! - Online and Offline mean "at the last scan of its network that checked
//!   it". Nothing is checked in the background.
//! - New means not seen in any earlier scan of that network. The first scan
//!   of a network, and the records built from results saved before v0.6.0,
//!   are not marked New.
//! - The device kind is inferred from what the device answered (role, mDNS
//!   services, ports, NetBIOS), with the evidence, unless the user sets it.
//! - Manufacturer stays Unavailable: no openly licensed vendor list is bundled.

use std::fmt::Write;

use crate::engine::{Device, NOT_RESPONDING};
use crate::ipv4;
use crate::json::{obj, parse, strs, Value};
use crate::wire;

pub const FORMAT: &str = "network-administrator-inventory";
pub const FORMAT_VERSION: u32 = 1;
const MAX_HISTORY: usize = 40;
const MAX_IPS: usize = 20;
const MAX_NAMES: usize = 12;
const MAX_MERGED: usize = 500;

/// The device kinds, in the order the Filter menu and the Edit drop-down show them.
pub const KINDS: [&str; 9] = ["Router", "Computer", "Phone or tablet", "Printer", "TV or media", "Storage", "Smart home", "Other", "Unknown"];

pub const MANUFACTURER_NOTE: &str = "No openly licensed vendor (OUI) list is bundled, so the manufacturer cannot be looked up.";

#[derive(Clone, Debug, Default, PartialEq)]
pub struct Rec {
    pub id: String,
    pub net: String,
    pub net_label: String,
    pub interface: Option<String>,
    pub transport: Option<String>,
    pub subnet: Option<String>,
    pub ip: u32,
    /// (ip, first seen, last seen), newest last.
    pub ips: Vec<(u32, i64, i64)>,
    pub mac: Option<String>,
    pub mac_source: Option<String>,
    /// (name, source), in the order first found.
    pub names: Vec<(String, String)>,
    pub services: Vec<String>,
    pub method: Option<String>,
    pub rtt_ms: Option<u32>,
    /// "self" or "gateway", from the scan (reported by the operating system).
    pub role: Option<String>,
    /// (kind, evidence)
    pub kind_auto: Option<(String, String)>,
    pub kind_user: Option<String>,
    pub label: String,
    pub notes: String,
    pub first_seen: i64,
    pub last_seen: i64,
    pub last_checked: i64,
    pub times_seen: u32,
    pub online: bool,
    pub is_new: bool,
    pub matched_by: String,
    pub history: Vec<(i64, String)>,
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct NetRec {
    pub key: String,
    pub label: String,
    pub last_scan: i64,
    pub scans: u32,
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct Inventory {
    pub next_id: u32,
    pub devices: Vec<Rec>,
    pub nets: Vec<NetRec>,
    pub merged: Vec<String>,
    pub seen_at: i64,
}

// ------------------------------------------------------------------ helpers

fn s_opt(v: &Value, k: &str) -> Option<String> {
    v.get(k).opt_str().filter(|s| !s.is_empty())
}

fn opt_val(s: &Option<String>) -> Value {
    s.clone().into()
}

fn esc(s: &str) -> String {
    let mut o = String::with_capacity(s.len());
    for c in s.chars() {
        match c {
            '&' => o.push_str("&amp;"),
            '<' => o.push_str("&lt;"),
            '>' => o.push_str("&gt;"),
            '"' => o.push_str("&quot;"),
            '\'' => o.push_str("&#39;"),
            c if (c as u32) < 0x20 && c != '\n' && c != '\t' => {}
            c => o.push(c),
        }
    }
    o
}

/// Days since 1970-01-01 to (year, month, day). Howard Hinnant's algorithm.
fn civil(days: i64) -> (i64, u32, u32) {
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = (doy - (153 * mp + 2) / 5 + 1) as u32;
    let m = if mp < 10 { mp + 3 } else { mp - 9 } as u32;
    (if m <= 2 { y + 1 } else { y }, m, d)
}

/// ISO 8601 local time with its offset, for example 2026-12-29T17:05:00-05:00.
/// `offset_min` is minutes east of UTC. 0 gives "Z".
pub fn iso(ms: i64, offset_min: i64) -> String {
    if ms <= 0 {
        return String::new();
    }
    let t = ms.div_euclid(1000) + offset_min * 60;
    let (y, mo, d) = civil(t.div_euclid(86_400));
    let s = t.rem_euclid(86_400);
    let mut out = format!("{y:04}-{mo:02}-{d:02}T{:02}:{:02}:{:02}", s / 3600, s % 3600 / 60, s % 60);
    if offset_min == 0 {
        out.push('Z');
    } else {
        let a = offset_min.abs();
        let _ = write!(out, "{}{:02}:{:02}", if offset_min < 0 { '-' } else { '+' }, a / 60, a % 60);
    }
    out
}

pub fn readable(ms: i64, offset_min: i64) -> String {
    let i = iso(ms, offset_min);
    if i.is_empty() {
        return "Unknown".into();
    }
    format!("{} {}", &i[0..10], &i[11..16])
}

// ------------------------------------------------------------ (de)serialize

impl Rec {
    pub fn to_value(&self) -> Value {
        obj(vec![
            ("id", self.id.clone().into()),
            ("network", self.net.clone().into()),
            ("networkLabel", self.net_label.clone().into()),
            ("interface", opt_val(&self.interface)),
            ("transport", opt_val(&self.transport)),
            ("subnet", opt_val(&self.subnet)),
            ("ip", ipv4::format(self.ip).into()),
            (
                "ips",
                Value::Arr(self.ips.iter().map(|(ip, f, l)| obj(vec![("ip", ipv4::format(*ip).into()), ("firstSeen", (*f).into()), ("lastSeen", (*l).into())])).collect()),
            ),
            ("mac", opt_val(&self.mac)),
            ("macSource", opt_val(&self.mac_source)),
            ("names", Value::Arr(self.names.iter().map(|(n, s)| obj(vec![("name", n.into()), ("source", s.into())])).collect())),
            ("services", strs(&self.services)),
            ("method", opt_val(&self.method)),
            ("rttMs", self.rtt_ms.into()),
            ("role", opt_val(&self.role)),
            (
                "kindAuto",
                match &self.kind_auto {
                    Some((k, e)) => obj(vec![("kind", k.into()), ("evidence", e.into())]),
                    None => Value::Null,
                },
            ),
            ("kindUser", opt_val(&self.kind_user)),
            ("label", self.label.clone().into()),
            ("notes", self.notes.clone().into()),
            ("firstSeen", self.first_seen.into()),
            ("lastSeen", self.last_seen.into()),
            ("lastChecked", self.last_checked.into()),
            ("timesSeen", self.times_seen.into()),
            ("online", self.online.into()),
            ("isNew", self.is_new.into()),
            ("matchedBy", self.matched_by.clone().into()),
            ("history", Value::Arr(self.history.iter().map(|(at, t)| obj(vec![("at", (*at).into()), ("text", t.into())])).collect())),
        ])
    }

    pub fn from_value(v: &Value) -> Option<Rec> {
        let ip = v.get("ip").as_str().and_then(ipv4::parse_ipv4)?;
        let net = s_opt(v, "network")?;
        let kind_ok = |k: &str| KINDS.contains(&k);
        Some(Rec {
            id: s_opt(v, "id").unwrap_or_default(),
            net_label: s_opt(v, "networkLabel").unwrap_or_else(|| net.clone()),
            net,
            interface: s_opt(v, "interface"),
            transport: s_opt(v, "transport"),
            subnet: s_opt(v, "subnet"),
            ip,
            ips: v
                .get("ips")
                .as_arr()
                .iter()
                .filter_map(|x| Some((x.get("ip").as_str().and_then(ipv4::parse_ipv4)?, x.get("firstSeen").as_i64().unwrap_or(0), x.get("lastSeen").as_i64().unwrap_or(0))))
                .take(MAX_IPS)
                .collect(),
            mac: s_opt(v, "mac").map(|m| m.to_ascii_lowercase()),
            mac_source: s_opt(v, "macSource"),
            names: v.get("names").as_arr().iter().filter_map(|n| Some((s_opt(n, "name")?, s_opt(n, "source").unwrap_or_else(|| "Saved".into())))).take(MAX_NAMES).collect(),
            services: v.get("services").as_arr().iter().filter_map(|s| s.opt_str()).collect(),
            method: s_opt(v, "method"),
            rtt_ms: v.get("rttMs").as_u32(),
            role: s_opt(v, "role").filter(|r| r == "self" || r == "gateway"),
            kind_auto: {
                let k = v.get("kindAuto");
                match (s_opt(k, "kind"), s_opt(k, "evidence")) {
                    (Some(kind), Some(e)) if kind_ok(&kind) => Some((kind, e)),
                    _ => None,
                }
            },
            kind_user: s_opt(v, "kindUser").filter(|k| kind_ok(k)),
            label: v.get("label").str_or("").chars().take(80).collect(),
            notes: v.get("notes").str_or("").chars().take(2000).collect(),
            first_seen: v.get("firstSeen").as_i64().unwrap_or(0),
            last_seen: v.get("lastSeen").as_i64().unwrap_or(0),
            last_checked: v.get("lastChecked").as_i64().unwrap_or(0),
            times_seen: v.get("timesSeen").as_u32().unwrap_or(1),
            online: v.get("online").truthy(),
            is_new: v.get("isNew").truthy(),
            matched_by: s_opt(v, "matchedBy").filter(|m| m == "mac" || m == "ip").unwrap_or_else(|| "ip".into()),
            history: v.get("history").as_arr().iter().filter_map(|h| Some((h.get("at").as_i64().unwrap_or(0), s_opt(h, "text")?))).take(MAX_HISTORY).collect(),
        })
    }

    pub fn name(&self) -> Option<&str> {
        self.names.first().map(|(n, _)| n.as_str())
    }

    /// What the list shows as the device's name.
    pub fn title(&self) -> String {
        if !self.label.trim().is_empty() {
            return self.label.trim().to_string();
        }
        if self.role.as_deref() == Some("self") {
            return "This device".into();
        }
        self.name().map(str::to_string).unwrap_or_else(|| ipv4::format(self.ip))
    }

    pub fn kind(&self) -> &str {
        self.kind_user.as_deref().or(self.kind_auto.as_ref().map(|(k, _)| k.as_str())).unwrap_or("Unknown")
    }

    fn note(&mut self, at: i64, text: String) {
        self.history.push((at, text));
        if self.history.len() > MAX_HISTORY {
            let cut = self.history.len() - MAX_HISTORY;
            self.history.drain(0..cut);
        }
    }

    fn status(&self) -> &'static str {
        if self.is_new {
            "new"
        } else if self.online {
            "online"
        } else {
            "offline"
        }
    }
}

impl Inventory {
    pub fn from_value(v: &Value) -> Inventory {
        let devices: Vec<Rec> = v.get("devices").as_arr().iter().filter_map(Rec::from_value).collect();
        let mut inv = Inventory {
            next_id: v.get("nextId").as_u32().unwrap_or(1),
            nets: v
                .get("networks")
                .as_arr()
                .iter()
                .filter_map(|n| {
                    Some(NetRec { key: s_opt(n, "key")?, label: s_opt(n, "label").unwrap_or_default(), last_scan: n.get("lastScan").as_i64().unwrap_or(0), scans: n.get("scans").as_u32().unwrap_or(0) })
                })
                .collect(),
            merged: v.get("merged").as_arr().iter().filter_map(|s| s.opt_str()).collect(),
            seen_at: v.get("seenAt").as_i64().unwrap_or(0),
            devices,
        };
        // Every record needs a unique id.
        let mut used: Vec<String> = Vec::new();
        for i in 0..inv.devices.len() {
            if inv.devices[i].id.is_empty() || used.contains(&inv.devices[i].id) {
                inv.devices[i].id = inv.fresh_id();
            }
            used.push(inv.devices[i].id.clone());
            if let Some(n) = inv.devices[i].id.strip_prefix('d').and_then(|n| n.parse::<u32>().ok()) {
                inv.next_id = inv.next_id.max(n + 1);
            }
        }
        inv
    }

    pub fn to_value(&self) -> Value {
        obj(vec![
            ("format", FORMAT.into()),
            ("formatVersion", FORMAT_VERSION.into()),
            ("nextId", self.next_id.into()),
            ("seenAt", self.seen_at.into()),
            (
                "networks",
                Value::Arr(self.nets.iter().map(|n| obj(vec![("key", n.key.clone().into()), ("label", n.label.clone().into()), ("lastScan", n.last_scan.into()), ("scans", n.scans.into())])).collect()),
            ),
            ("merged", strs(&self.merged)),
            ("devices", Value::Arr(self.devices.iter().map(Rec::to_value).collect())),
        ])
    }

    fn fresh_id(&mut self) -> String {
        let id = format!("d{}", self.next_id);
        self.next_id += 1;
        id
    }

    pub fn find(&self, id: &str) -> Option<usize> {
        self.devices.iter().position(|d| d.id == id)
    }
}

// ----------------------------------------------------------- classification

fn has_service(d: &Device, list: &[&str]) -> Option<String> {
    d.services.iter().find(|s| list.iter().any(|l| s.starts_with(l))).cloned()
}

/// Infer a device kind from what it answered. None means Unknown.
pub fn classify(d: &Device, platform: Option<&str>) -> Option<(String, String)> {
    let k = |kind: &str, e: String| Some((kind.to_string(), e));
    if d.is_self {
        let p = platform.unwrap_or("");
        if p.contains("Android") {
            return k("Phone or tablet", format!("This is the device that ran the scan, in the Android app ({p})"));
        }
        if !p.is_empty() {
            return k("Computer", format!("This is the device that ran the scan, through the local server ({p})"));
        }
    }
    if d.is_gateway {
        return k("Router", "It is the default gateway that the operating system reports for this network".into());
    }
    let svc = |kind: &str, list: &[&str], what: &str| has_service(d, list).map(|s| (kind.to_string(), format!("It announces the mDNS service {s}, which {what}")));
    let by_service = svc("Printer", &["_ipp", "_printer", "_pdl-datastream", "_uscan", "_scanner"], "printers and scanners use")
        .or_else(|| svc("TV or media", &["_airplay", "_raop", "_googlecast", "_spotify-connect", "_amzn-wplay", "_roku", "_androidtvremote", "_mediaremotetv", "_sonos"], "TVs, speakers and media players use"))
        .or_else(|| svc("Storage", &["_adisk", "_afpovertcp", "_nfs"], "network storage uses"))
        .or_else(|| svc("Smart home", &["_hap", "_homekit", "_matter", "_hue", "_esphomelib", "_shelly", "_miio"], "smart home devices use"))
        .or_else(|| svc("Phone or tablet", &["_companion-link", "_apple-mobdev2"], "Apple phones and tablets use"))
        .or_else(|| svc("Computer", &["_workstation", "_ssh", "_sftp-ssh", "_rfb", "_smb"], "computers and file servers use"));
    if by_service.is_some() {
        return by_service;
    }
    let m = d.method.as_deref().unwrap_or("");
    if m.contains("TCP port 62078") {
        return k("Phone or tablet", "TCP port 62078 answered; Apple iPhones and iPads use it for syncing".into());
    }
    if d.names.iter().any(|(_, s)| s == "NetBIOS") {
        return k("Computer", "It answered a NetBIOS name query, as Windows computers and Samba servers do".into());
    }
    if m.contains("TCP port 445") {
        return k("Computer", "TCP port 445 (Windows file sharing) answered".into());
    }
    if m.contains("TCP port 22 ") {
        return k("Computer", "TCP port 22 (SSH) answered".into());
    }
    None
}

// -------------------------------------------------------------------- merge

fn net_key(scan: &Value) -> String {
    let n = scan.get("network");
    n.get("subnet").opt_str().or_else(|| scan.get("range").opt_str()).unwrap_or_else(|| "unknown".into())
}

fn net_label(scan: &Value, key: &str) -> String {
    let n = scan.get("network");
    n.get("label").opt_str().unwrap_or_else(|| format!("{} · {} · {key}", n.get("transport").str_or("Network"), n.get("interface").str_or("unknown interface")))
}

fn scan_time(scan: &Value) -> i64 {
    scan.get("finishedAt").as_i64().filter(|t| *t > 0).or(scan.get("savedAt").as_i64()).or(scan.get("startedAt").as_i64()).unwrap_or(0)
}

fn same_mac(a: &Option<String>, b: &Option<String>) -> Option<bool> {
    match (a, b) {
        (Some(x), Some(y)) => Some(x.eq_ignore_ascii_case(y)),
        _ => None,
    }
}

/// What one merge did.
#[derive(Default, Debug)]
pub struct MergeResult {
    pub merged: bool,
    pub added: Vec<String>,
    pub updated: usize,
    pub offline: usize,
}

/// Add one finished Discovery result to the inventory. `seed` is for results
/// saved before v0.6.0: nothing they add is marked New.
pub fn merge(inv: &mut Inventory, scan: &Value, now: i64, seed: bool) -> MergeResult {
    let mut out = MergeResult::default();
    if scan.get("running").truthy() || scan.get("devices").is_null() {
        return out;
    }
    let key = net_key(scan);
    let at = match scan_time(scan) {
        0 => now,
        t => t,
    };
    let scan_id = format!("{key}|{}|{}", scan.get("startedAt").as_i64().unwrap_or(0), at);
    if inv.merged.contains(&scan_id) {
        return out;
    }
    out.merged = true;
    let label = net_label(scan, &key);
    let n = scan.get("network");
    let iface = n.get("interface").opt_str().or_else(|| scan.get("devices").as_arr().first().and_then(|d| d.get("interface").opt_str()));
    let transport = n.get("transport").opt_str();
    let subnet = n.get("subnet").opt_str();
    let platform = scan.get("platform").opt_str();
    let refresh = scan.get("mode").as_str() == Some("refresh");
    let complete = !scan.get("cancelled").truthy() && scan.get("phase").as_str() != Some("cancelled");
    let range = scan.get("range").as_str().and_then(|r| ipv4::parse_range(r).ok());
    let known_net = inv.nets.iter().any(|x| x.key == key);

    let mut devs: Vec<Device> = scan.get("devices").as_arr().iter().filter_map(Device::from_value).filter(|d| ipv4::is_local(d.ip)).collect();
    // Devices with a MAC first, so a moved device keeps its record.
    devs.sort_by_key(|d| (d.mac.is_none(), d.ip));
    let mut matched: Vec<usize> = Vec::new();

    for d in &devs {
        let found = d.reachability.as_deref() != Some(NOT_RESPONDING);
        let dmac = d.mac.as_ref().map(|m| m.to_ascii_lowercase());
        let by_mac = dmac.as_ref().and_then(|m| inv.devices.iter().enumerate().position(|(i, r)| r.net == key && r.mac.as_deref() == Some(m.as_str()) && !matched.contains(&i)));
        let by_ip = || inv.devices.iter().enumerate().position(|(i, r)| r.net == key && r.ip == d.ip && !matched.contains(&i) && same_mac(&r.mac, &dmac) != Some(false));
        let (idx, mac_match) = match by_mac {
            Some(i) => (Some(i), true),
            None => (by_ip(), false),
        };
        let idx = match idx {
            Some(i) => i,
            None => {
                if !found {
                    continue; // a device that did not answer creates no record
                }
                let id = inv.fresh_id();
                let mut r = Rec {
                    id: id.clone(),
                    net: key.clone(),
                    net_label: label.clone(),
                    ip: d.ip,
                    first_seen: at,
                    is_new: known_net && !seed && !d.is_self,
                    matched_by: "ip".into(),
                    ..Default::default()
                };
                r.note(at, format!("First seen at {} on {label}", ipv4::format(d.ip)));
                inv.devices.push(r);
                out.added.push(id);
                inv.devices.len() - 1
            }
        };
        matched.push(idx);
        let r = &mut inv.devices[idx];
        r.net_label = label.clone();
        if iface.is_some() {
            r.interface = iface.clone();
        }
        if transport.is_some() {
            r.transport = transport.clone();
        }
        if subnet.is_some() {
            r.subnet = subnet.clone();
        }
        r.last_checked = r.last_checked.max(at);
        if !found {
            if r.online {
                r.online = false;
                r.note(at, "Did not answer when it was checked again".into());
                out.offline += 1;
            }
            continue;
        }
        if mac_match {
            r.matched_by = "mac".into();
        }
        if r.ip != d.ip {
            r.note(at, format!("IP address changed from {} to {}", ipv4::format(r.ip), ipv4::format(d.ip)));
            r.ip = d.ip;
        }
        match r.ips.iter_mut().find(|x| x.0 == d.ip) {
            Some(x) => {
                x.1 = x.1.min(at);
                x.2 = x.2.max(at);
            }
            None => {
                r.ips.push((d.ip, at, at));
                if r.ips.len() > MAX_IPS {
                    r.ips.remove(0);
                }
            }
        }
        if let Some(m) = &dmac {
            if r.mac.is_none() {
                if !r.history.is_empty() && r.times_seen > 0 {
                    r.note(at, format!("MAC address found: {m} ({})", d.mac_source.as_deref().unwrap_or("source not recorded")));
                }
                r.mac = Some(m.clone());
                r.mac_source = d.mac_source.clone();
            }
        }
        // The names this scan gave come first, in its order; older names follow.
        let mut names: Vec<(String, String)> = Vec::new();
        for (name, src) in &d.names {
            if names.iter().any(|(x, _)| x.eq_ignore_ascii_case(name)) {
                continue;
            }
            if r.times_seen > 0 && !r.names.iter().any(|(x, _)| x.eq_ignore_ascii_case(name)) {
                r.note(at, format!("New name: {name} ({src})"));
            }
            names.push((name.clone(), src.clone()));
        }
        if at >= r.last_seen || r.names.is_empty() {
            for old in r.names.drain(..) {
                if !names.iter().any(|(x, _)| x.eq_ignore_ascii_case(&old.0)) {
                    names.push(old);
                }
            }
            names.truncate(MAX_NAMES);
            r.names = names;
        } else {
            for n in names {
                if !r.names.iter().any(|(x, _)| x.eq_ignore_ascii_case(&n.0)) && r.names.len() < MAX_NAMES {
                    r.names.push(n);
                }
            }
        }
        for s in &d.services {
            if !r.services.contains(s) {
                r.services.push(s.clone());
            }
        }
        if d.method.is_some() {
            r.method = d.method.clone();
        }
        if d.rtt_ms.is_some() {
            r.rtt_ms = d.rtt_ms;
        }
        r.role = if d.is_self {
            Some("self".into())
        } else if d.is_gateway {
            Some("gateway".into())
        } else {
            r.role.clone()
        };
        if let Some(k) = classify(d, platform.as_deref()) {
            r.kind_auto = Some(k);
        }
        if !r.online && r.times_seen > 0 {
            r.note(at, "Answered again after being offline".into());
        }
        if at >= r.last_seen {
            r.online = true;
        }
        r.last_seen = r.last_seen.max(at);
        r.first_seen = if r.first_seen == 0 { at } else { r.first_seen.min(at) };
        r.times_seen += 1;
        out.updated += 1;
    }

    // A full scan that finished: every record in its range that it did not find is offline.
    if complete && !refresh {
        for (i, r) in inv.devices.iter_mut().enumerate() {
            if r.net != key || matched.contains(&i) || r.last_checked > at {
                continue;
            }
            if range.as_ref().map(|g| g.contains(r.ip)).unwrap_or(false) {
                r.last_checked = at;
                if r.online {
                    r.online = false;
                    r.note(at, "Not found in a scan of its network".into());
                    out.offline += 1;
                }
            }
        }
    }

    match inv.nets.iter_mut().find(|x| x.key == key) {
        Some(x) => {
            x.label = label;
            x.last_scan = x.last_scan.max(at);
            x.scans += 1;
        }
        None => inv.nets.push(NetRec { key, label, last_scan: at, scans: 1 }),
    }
    inv.merged.push(scan_id);
    if inv.merged.len() > MAX_MERGED {
        let cut = inv.merged.len() - MAX_MERGED;
        inv.merged.drain(0..cut);
    }
    out
}

// --------------------------------------------------------------- the list

pub struct Query {
    pub text: String,
    pub network: Option<String>,
    pub online: bool,
    pub offline: bool,
    pub new: bool,
    pub has_mac: bool,
    pub has_label: bool,
    pub kinds: Vec<String>,
    pub sort: String,
}

impl Query {
    pub fn from_value(v: &Value) -> Query {
        let f = v.get("filters");
        Query {
            text: v.get("text").str_or("").trim().to_lowercase(),
            network: s_opt(v, "network").filter(|n| n != "all"),
            online: f.get("online").truthy(),
            offline: f.get("offline").truthy(),
            new: f.get("new").truthy(),
            has_mac: f.get("hasMac").truthy(),
            has_label: f.get("hasLabel").truthy(),
            kinds: f.get("kinds").as_arr().iter().filter_map(|k| k.opt_str()).collect(),
            sort: v.get("sort").str_or("lastSeen").to_string(),
        }
    }

    fn matches(&self, r: &Rec) -> bool {
        if let Some(n) = &self.network {
            if &r.net != n {
                return false;
            }
        }
        if !self.text.is_empty() {
            let mut hay = format!("{} {} {} {}", r.label, ipv4::format(r.ip), r.mac.clone().unwrap_or_default(), r.notes);
            for (n, _) in &r.names {
                hay.push(' ');
                hay.push_str(n);
            }
            for (ip, _, _) in &r.ips {
                hay.push(' ');
                hay.push_str(&ipv4::format(*ip));
            }
            let hay = hay.to_lowercase();
            if !self.text.split_whitespace().all(|w| hay.contains(w)) {
                return false;
            }
        }
        // Status boxes: any ticked status may match.
        if self.online || self.offline || self.new {
            let ok = (self.online && r.online) || (self.offline && !r.online) || (self.new && r.is_new);
            if !ok {
                return false;
            }
        }
        if self.has_mac && r.mac.is_none() {
            return false;
        }
        if self.has_label && r.label.trim().is_empty() {
            return false;
        }
        if !self.kinds.is_empty() && !self.kinds.iter().any(|k| k == r.kind()) {
            return false;
        }
        true
    }
}

fn row(r: &Rec) -> Value {
    obj(vec![
        ("id", r.id.clone().into()),
        ("title", r.title().into()),
        ("name", r.name().map(str::to_string).into()),
        ("ip", ipv4::format(r.ip).into()),
        ("mac", opt_val(&r.mac)),
        ("kind", r.kind().into()),
        ("role", opt_val(&r.role)),
        ("status", r.status().into()),
        ("online", r.online.into()),
        ("isNew", r.is_new.into()),
        ("lastSeen", r.last_seen.into()),
        ("firstSeen", r.first_seen.into()),
        ("network", r.net.clone().into()),
        ("networkLabel", r.net_label.clone().into()),
        ("hasLabel", (!r.label.trim().is_empty()).into()),
    ])
}

/// Indices of the records the query shows, sorted.
pub fn select(inv: &Inventory, q: &Query) -> Vec<usize> {
    let mut idx: Vec<usize> = (0..inv.devices.len()).filter(|i| q.matches(&inv.devices[*i])).collect();
    let d = &inv.devices;
    match q.sort.as_str() {
        "firstSeen" => idx.sort_by(|a, b| d[*b].first_seen.cmp(&d[*a].first_seen).then(d[*a].ip.cmp(&d[*b].ip))),
        "name" => idx.sort_by(|a, b| d[*a].title().to_lowercase().cmp(&d[*b].title().to_lowercase()).then(d[*a].ip.cmp(&d[*b].ip))),
        "ip" => idx.sort_by(|a, b| d[*a].net.cmp(&d[*b].net).then(d[*a].ip.cmp(&d[*b].ip))),
        _ => idx.sort_by(|a, b| d[*b].last_seen.cmp(&d[*a].last_seen).then(d[*a].ip.cmp(&d[*b].ip))),
    }
    idx
}

pub fn list(inv: &Inventory, q: &Query) -> Value {
    let idx = select(inv, q);
    let in_net = |r: &&Rec| q.network.as_ref().map(|n| &r.net == n).unwrap_or(true);
    let scope: Vec<&Rec> = inv.devices.iter().filter(in_net).collect();
    let count = |f: &dyn Fn(&Rec) -> bool| scope.iter().filter(|r| f(r)).count();
    let kinds: Vec<Value> = KINDS
        .iter()
        .map(|k| obj(vec![("kind", (*k).into()), ("count", count(&|r: &Rec| r.kind() == *k).into())]))
        .collect();
    let nets: Vec<Value> = inv
        .nets
        .iter()
        .map(|n| obj(vec![("key", n.key.clone().into()), ("label", n.label.clone().into()), ("lastScan", n.last_scan.into()), ("count", inv.devices.iter().filter(|r| r.net == n.key).count().into())]))
        .collect();
    let last_scan = inv.nets.iter().filter(|n| q.network.as_ref().map(|k| &n.key == k).unwrap_or(true)).map(|n| n.last_scan).max().unwrap_or(0);
    obj(vec![
        ("items", Value::Arr(idx.iter().map(|i| row(&inv.devices[*i])).collect())),
        ("shown", idx.len().into()),
        ("total", inv.devices.len().into()),
        (
            "counts",
            obj(vec![
                ("all", scope.len().into()),
                ("online", count(&|r: &Rec| r.online).into()),
                ("offline", count(&|r: &Rec| !r.online).into()),
                ("new", count(&|r: &Rec| r.is_new).into()),
                ("withMac", count(&|r: &Rec| r.mac.is_some()).into()),
                ("withLabel", count(&|r: &Rec| !r.label.trim().is_empty()).into()),
            ]),
        ),
        ("newIds", Value::Arr(inv.devices.iter().filter(|r| r.is_new).map(|r| Value::from(r.id.clone())).collect())),
        ("networks", Value::Arr(nets)),
        ("kinds", Value::Arr(kinds)),
        ("lastScan", last_scan.into()),
    ])
}

// ----------------------------------------------------------------- details

fn kv(label: &str, value: Option<String>, tag: &str, source: Option<String>, note: Option<String>) -> Value {
    let (value, tag) = match value {
        Some(v) if !v.is_empty() => (v, tag),
        _ => ("Unknown".to_string(), "unavailable"),
    };
    obj(vec![("label", label.into()), ("value", value.into()), ("tag", tag.into()), ("source", source.into()), ("note", note.into())])
}

pub fn details(inv: &Inventory, id: &str) -> Value {
    let Some(i) = inv.find(id) else { return Value::Null };
    let r = &inv.devices[i];
    let mac_note = r.mac.as_ref().map(|m| {
        if wire::mac_is_local(m) {
            "Locally administered (often randomized) address: it identifies the device on this network only".to_string()
        } else {
            "Globally unique address".to_string()
        }
    });
    let other_names: Vec<String> = r.names.iter().skip(1).map(|(n, s)| format!("{n} ({s})")).collect();
    let mut identity = Vec::new();
    if !r.label.trim().is_empty() {
        identity.push(kv("Your label", Some(r.label.clone()), "yours", None, None));
    }
    identity.extend([kv("Hostname", r.names.first().map(|(n, _)| n.clone()), "verified", r.names.first().map(|(_, s)| s.clone()), None)]);
    if !other_names.is_empty() {
        identity.push(kv("Other names", Some(other_names.join(", ")), "verified", None, None));
    }
    identity.extend([
        kv("MAC address", r.mac.clone(), "verified", r.mac_source.clone(), mac_note.or_else(|| Some("No method returned a MAC address. On Android, apps cannot read the neighbor table, so most devices have none.".into()))),
        obj(vec![("label", "Manufacturer".into()), ("value", "Unknown".into()), ("tag", "unavailable".into()), ("source", Value::Null), ("note", MANUFACTURER_NOTE.into())]),
    ]);
    let mut network = vec![
        kv("IP address", Some(ipv4::format(r.ip)), "verified", r.method.clone(), None),
        kv("Network", Some(r.net_label.clone()), "verified", Some("the operating system".into()), None),
        kv("Interface", r.interface.clone(), "verified", Some("the operating system".into()), None),
        kv("Subnet", r.subnet.clone().or(Some(r.net.clone())), "verified", None, None),
        kv("Response time", r.rtt_ms.map(|m| format!("{m} ms at the last answer")), "verified", None, None),
    ];
    if let Some(role) = r.role.as_deref() {
        network.insert(4, kv("Role", Some(if role == "self" { "This device".into() } else { "Default gateway".into() }), "verified", Some("the operating system".into()), None));
    }
    if !r.services.is_empty() {
        network.push(kv("mDNS services", Some(r.services.join(", ")), "verified", None, None));
    }
    let (kind, kind_tag, kind_note) = match (&r.kind_user, &r.kind_auto) {
        (Some(k), _) => (k.clone(), "yours", r.kind_auto.as_ref().map(|(a, e)| format!("Set by you. The app inferred {a}: {e}."))),
        (None, Some((k, e))) => (k.clone(), "inferred", Some(format!("{e}."))),
        (None, None) => ("Unknown".into(), "unavailable", Some("Nothing the device answered points to a kind. You can set it with Edit.".into())),
    };
    let ips: Vec<String> = r.ips.iter().rev().map(|(ip, _, _)| ipv4::format(*ip)).collect();
    let seen = vec![
        obj(vec![("label", "Status".into()), ("value", (if r.online { "Online at the last scan" } else { "Offline at the last scan" }).into()), ("tag", "verified".into()), ("source", Value::Null), ("note", Value::Null)]),
        obj(vec![("label", "First seen".into()), ("value", r.first_seen.into()), ("tag", "verified".into()), ("time", true.into())]),
        obj(vec![("label", "Last seen".into()), ("value", r.last_seen.into()), ("tag", "verified".into()), ("time", true.into())]),
        obj(vec![("label", "Last checked".into()), ("value", r.last_checked.into()), ("tag", "verified".into()), ("time", true.into())]),
        kv("Scans that found it", Some(r.times_seen.to_string()), "verified", None, None),
        kv("IP addresses used", Some(ips.join(", ")), "verified", None, None),
        kv(
            "Matched by",
            Some(if r.matched_by == "mac" { "MAC address".into() } else { "IP address only".into() }),
            "verified",
            None,
            if r.matched_by == "mac" { None } else { Some("If this device moves to another IP address, it will show up as a new device.".into()) },
        ),
    ];
    let section = |title: &str, rows: Vec<Value>| obj(vec![("title", title.into()), ("rows", Value::Arr(rows))]);
    obj(vec![
        ("id", r.id.clone().into()),
        ("title", r.title().into()),
        ("status", r.status().into()),
        ("online", r.online.into()),
        ("isNew", r.is_new.into()),
        ("ip", ipv4::format(r.ip).into()),
        ("network", r.net.clone().into()),
        ("label", r.label.clone().into()),
        ("notes", r.notes.clone().into()),
        ("kind", obj(vec![("value", kind.into()), ("tag", kind_tag.into()), ("note", kind_note.into())])),
        ("kindUser", opt_val(&r.kind_user)),
        ("sections", Value::Arr(vec![section("Identity", identity), section("Network", network), section("Seen", seen)])),
        ("history", Value::Arr(r.history.iter().rev().map(|(at, t)| obj(vec![("at", (*at).into()), ("text", t.into())])).collect())),
    ])
}

// -------------------------------------------------------------- user edits

pub fn edit(inv: &mut Inventory, v: &Value, now: i64) -> bool {
    let Some(i) = inv.find(v.get("id").str_or("")) else { return false };
    let r = &mut inv.devices[i];
    let label: String = v.get("label").str_or("").trim().chars().take(80).collect();
    let notes: String = v.get("notes").str_or("").chars().take(2000).collect();
    let kind = v.get("kind").as_str().filter(|k| KINDS.contains(k)).map(str::to_string);
    if label != r.label {
        r.note(now, if label.is_empty() { "Your label removed".into() } else { format!("Your label set to {label}") });
        r.label = label;
    }
    if kind != r.kind_user {
        r.note(now, match &kind { Some(k) => format!("Kind set by you to {k}"), None => "Kind set back to the inferred one".into() });
        r.kind_user = kind;
    }
    if notes != r.notes {
        r.notes = notes;
    }
    true
}

pub fn forget(inv: &mut Inventory, id: &str) -> bool {
    match inv.find(id) {
        Some(i) => {
            inv.devices.remove(i);
            true
        }
        None => false,
    }
}

pub fn mark_seen(inv: &mut Inventory, ids: &[Value], now: i64) -> usize {
    let mut n = 0;
    for r in inv.devices.iter_mut() {
        if r.is_new && (ids.is_empty() || ids.iter().any(|x| x.as_str() == Some(r.id.as_str()))) {
            r.is_new = false;
            n += 1;
        }
    }
    inv.seen_at = now;
    n
}

// ----------------------------------------------------------------- exports

fn csv_field(s: &str) -> String {
    // Quote every field; a leading = + - @ is prefixed so spreadsheets do not run it as a formula.
    let mut t = s.replace('"', "\"\"");
    if t.starts_with(['=', '+', '-', '@']) {
        t.insert(0, '\'');
    }
    format!("\"{t}\"")
}

pub fn csv(inv: &Inventory, idx: &[usize], tz: i64) -> String {
    let mut s = String::from("\u{feff}");
    s.push_str("Name,Your label,Hostname,Hostname source,Other names,IP address,Earlier IP addresses,MAC address,MAC source,Manufacturer,Kind,Kind source,Role,Network,Interface,Subnet,Status at last scan,New,First seen,Last seen,Last checked,Scans that found it,Matched by,Detected by,mDNS services,Notes\r\n");
    for i in idx {
        let r = &inv.devices[*i];
        let kind_src = if r.kind_user.is_some() { "Set by you" } else if r.kind_auto.is_some() { "Inferred" } else { "Unavailable" };
        let earlier: Vec<String> = r.ips.iter().filter(|x| x.0 != r.ip).map(|x| ipv4::format(x.0)).collect();
        let others: Vec<String> = r.names.iter().skip(1).map(|(n, s)| format!("{n} ({s})")).collect();
        let f = [
            r.title(),
            r.label.clone(),
            r.name().unwrap_or("").to_string(),
            r.names.first().map(|x| x.1.clone()).unwrap_or_default(),
            others.join("; "),
            ipv4::format(r.ip),
            earlier.join("; "),
            r.mac.clone().unwrap_or_default(),
            r.mac_source.clone().unwrap_or_default(),
            "Unavailable".into(),
            r.kind().into(),
            kind_src.into(),
            match r.role.as_deref() {
                Some("self") => "This device".into(),
                Some("gateway") => "Default gateway".into(),
                _ => String::new(),
            },
            r.net_label.clone(),
            r.interface.clone().unwrap_or_default(),
            r.subnet.clone().unwrap_or_else(|| r.net.clone()),
            if r.online { "Online".into() } else { "Offline".into() },
            if r.is_new { "Yes".into() } else { "No".into() },
            iso(r.first_seen, tz),
            iso(r.last_seen, tz),
            iso(r.last_checked, tz),
            r.times_seen.to_string(),
            if r.matched_by == "mac" { "MAC address".into() } else { "IP address only".into() },
            r.method.clone().unwrap_or_default(),
            r.services.join("; "),
            r.notes.clone(),
        ];
        s.push_str(&f.iter().map(|x| csv_field(x)).collect::<Vec<_>>().join(","));
        s.push_str("\r\n");
    }
    s
}

pub fn json_file(inv: &Inventory, idx: &[usize], now: i64, app_version: &str, core_version: &str) -> String {
    let keys: Vec<&str> = idx.iter().map(|i| inv.devices[*i].net.as_str()).collect();
    obj(vec![
        ("format", FORMAT.into()),
        ("formatVersion", FORMAT_VERSION.into()),
        ("appVersion", app_version.into()),
        ("coreVersion", core_version.into()),
        ("exportedAt", now.into()),
        ("note", "Device Inventory exported by Network Administrator. Import it with Export, then Import a JSON file.".into()),
        (
            "networks",
            Value::Arr(
                inv.nets
                    .iter()
                    .filter(|n| keys.contains(&n.key.as_str()))
                    .map(|n| obj(vec![("key", n.key.clone().into()), ("label", n.label.clone().into()), ("lastScan", n.last_scan.into()), ("scans", n.scans.into())]))
                    .collect(),
            ),
        ),
        ("devices", Value::Arr(idx.iter().map(|i| inv.devices[*i].to_value()).collect())),
    ])
    .to_json_pretty()
}

pub fn html(inv: &Inventory, idx: &[usize], title: &str, generated: &str, tz: i64) -> String {
    let mut s = String::with_capacity(8192 + idx.len() * 600);
    let _ = write!(
        s,
        r#"<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>{t}</title><style>
body{{margin:0;padding:20px;background:#ffffff;color:#0b1220;font:17px/1.5 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}}
h1{{font-size:26px;margin:0 0 4px}}h2{{font-size:20px;margin:28px 0 8px}}p{{margin:4px 0}}.muted{{color:#334155}}
table{{border-collapse:collapse;width:100%;font-size:15px}}th,td{{text-align:left;padding:8px;border-bottom:1px solid #94a3b8;vertical-align:top}}th{{background:#e2e8f0}}
code{{font-size:15px}}.tag{{display:inline-block;padding:0 6px;border-radius:6px;font-size:13px;border:1px solid #334155}}
@media (prefers-color-scheme: dark){{body{{background:#0b1220;color:#f1f5f9}}.muted{{color:#cbd5e1}}th{{background:#1e293b}}th,td{{border-color:#475569}}.tag{{border-color:#cbd5e1}}}}
</style></head><body>"#,
        t = esc(title)
    );
    let _ = write!(s, "<h1>{}</h1><p class=\"muted\">Generated {} by Network Administrator. {} device{}.</p>", esc(title), esc(generated), idx.len(), if idx.len() == 1 { "" } else { "s" });
    s.push_str("<p>Online and Offline mean at the last scan of the device's network. Kind marked Inferred comes from what the device answered; Set by you is your own choice. Unknown means no method returned the value.</p>");
    let mut nets: Vec<&str> = Vec::new();
    for i in idx {
        if !nets.contains(&inv.devices[*i].net.as_str()) {
            nets.push(&inv.devices[*i].net);
        }
    }
    for key in nets {
        let label = inv.nets.iter().find(|n| n.key == key).map(|n| n.label.clone()).unwrap_or_else(|| key.to_string());
        let _ = write!(s, "<h2>{}</h2>", esc(&label));
        s.push_str("<table><thead><tr><th>Name</th><th>IP address</th><th>MAC address</th><th>Kind</th><th>Status</th><th>First seen</th><th>Last seen</th><th>Notes</th></tr></thead><tbody>");
        for i in idx.iter().filter(|i| inv.devices[**i].net == key) {
            let r = &inv.devices[*i];
            let u = |v: Option<String>| v.map(|x| esc(&x)).unwrap_or_else(|| "Unknown".into());
            let kind_src = if r.kind_user.is_some() { "Set by you" } else if r.kind_auto.is_some() { "Inferred" } else { "Unavailable" };
            let _ = write!(
                s,
                "<tr><td><strong>{}</strong>{}</td><td><code>{}</code></td><td><code>{}</code></td><td>{} <span class=\"tag\">{}</span></td><td>{}{}</td><td>{}</td><td>{}</td><td>{}</td></tr>",
                esc(&r.title()),
                r.name().filter(|n| *n != r.title()).map(|n| format!("<br><span class=\"muted\">{}</span>", esc(n))).unwrap_or_default(),
                esc(&ipv4::format(r.ip)),
                u(r.mac.clone()),
                esc(r.kind()),
                kind_src,
                if r.online { "Online" } else { "Offline" },
                if r.is_new { " · New" } else { "" },
                esc(&readable(r.first_seen, tz)),
                esc(&readable(r.last_seen, tz)),
                esc(&r.notes)
            );
        }
        s.push_str("</tbody></table>");
    }
    let _ = write!(s, "<p class=\"muted\">Manufacturer is Unavailable for every device. {}</p></body></html>\n", esc(MANUFACTURER_NOTE));
    s
}

// ------------------------------------------------------------------ import

/// Read an exported inventory file and merge it into `inv`.
/// Returns (added, updated) or a message.
pub fn import(inv: &mut Inventory, text: &str) -> Result<(usize, usize), String> {
    let v = parse(text).map_err(|_| "this is not a JSON file.".to_string())?;
    if v.get("format").as_str() != Some(FORMAT) {
        return Err("this is not a Device Inventory file from Network Administrator.".into());
    }
    if v.get("formatVersion").as_u32().unwrap_or(0) > FORMAT_VERSION {
        return Err("the file was made by a newer version of the app.".into());
    }
    let recs: Vec<Rec> = v.get("devices").as_arr().iter().filter_map(Rec::from_value).filter(|r| ipv4::is_local(r.ip)).collect();
    if recs.is_empty() && !v.get("devices").as_arr().is_empty() {
        return Err("the file has no device this app can read.".into());
    }
    let (mut added, mut updated) = (0, 0);
    for mut x in recs {
        x.is_new = false;
        let pos = inv
            .devices
            .iter()
            .position(|r| r.net == x.net && same_mac(&r.mac, &x.mac) == Some(true))
            .or_else(|| inv.devices.iter().position(|r| r.net == x.net && r.ip == x.ip && same_mac(&r.mac, &x.mac) != Some(false)));
        match pos {
            Some(i) => {
                let r = &mut inv.devices[i];
                let newer = x.last_seen > r.last_seen;
                if newer {
                    r.ip = x.ip;
                    r.online = x.online;
                    r.method = x.method.clone().or(r.method.take());
                    r.rtt_ms = x.rtt_ms.or(r.rtt_ms);
                    r.net_label = x.net_label.clone();
                }
                r.first_seen = if r.first_seen == 0 { x.first_seen } else { r.first_seen.min(x.first_seen.max(1)) };
                r.last_seen = r.last_seen.max(x.last_seen);
                r.last_checked = r.last_checked.max(x.last_checked);
                r.times_seen = r.times_seen.max(x.times_seen);
                if r.mac.is_none() {
                    r.mac = x.mac.clone();
                    r.mac_source = x.mac_source.clone();
                }
                for n in x.names {
                    if !r.names.iter().any(|(a, _)| a.eq_ignore_ascii_case(&n.0)) && r.names.len() < MAX_NAMES {
                        r.names.push(n);
                    }
                }
                for s in x.services {
                    if !r.services.contains(&s) {
                        r.services.push(s);
                    }
                }
                for ip in x.ips {
                    if !r.ips.iter().any(|y| y.0 == ip.0) && r.ips.len() < MAX_IPS {
                        r.ips.push(ip);
                    }
                }
                r.ips.sort_by_key(|y| y.2);
                if r.label.trim().is_empty() {
                    r.label = x.label;
                }
                if r.notes.trim().is_empty() {
                    r.notes = x.notes;
                }
                if r.kind_user.is_none() {
                    r.kind_user = x.kind_user;
                }
                if r.kind_auto.is_none() {
                    r.kind_auto = x.kind_auto;
                }
                for h in x.history {
                    if !r.history.contains(&h) {
                        r.history.push(h);
                    }
                }
                r.history.sort_by_key(|h| h.0);
                if r.history.len() > MAX_HISTORY {
                    let cut = r.history.len() - MAX_HISTORY;
                    r.history.drain(0..cut);
                }
                updated += 1;
            }
            None => {
                x.id = inv.fresh_id();
                inv.devices.push(x);
                added += 1;
            }
        }
    }
    for n in v.get("networks").as_arr() {
        if let Some(key) = s_opt(n, "key") {
            let last = n.get("lastScan").as_i64().unwrap_or(0);
            match inv.nets.iter_mut().find(|x| x.key == key) {
                Some(x) => x.last_scan = x.last_scan.max(last),
                None => inv.nets.push(NetRec { key, label: s_opt(n, "label").unwrap_or_default(), last_scan: last, scans: n.get("scans").as_u32().unwrap_or(0) }),
            }
        }
    }
    // A device in the file whose network has no record still needs one, for the drop-down.
    let missing: Vec<(String, String)> = inv.devices.iter().filter(|r| !inv.nets.iter().any(|n| n.key == r.net)).map(|r| (r.net.clone(), r.net_label.clone())).collect();
    for (key, label) in missing {
        if !inv.nets.iter().any(|n| n.key == key) {
            inv.nets.push(NetRec { key, label, last_scan: 0, scans: 0 });
        }
    }
    Ok((added, updated))
}

// ---------------------------------------------------------------- ABI glue

fn idx_of(inv: &Inventory, v: &Value) -> Vec<usize> {
    let ids = v.get("ids").as_arr();
    if v.get("ids").is_null() {
        return select(inv, &Query::from_value(v.get("query")));
    }
    let mut out: Vec<usize> = ids.iter().filter_map(|x| x.as_str().and_then(|id| inv.find(id))).collect();
    out.dedup();
    out
}

/// Dispatch for the inv.* operations.
pub fn call(op: &str, v: &Value, now: i64, app_core_version: &str) -> Option<Value> {
    let mut inv = Inventory::from_value(v.get("inventory"));
    let out = match op {
        "inv.empty" => obj(vec![("inventory", Inventory { next_id: 1, ..Default::default() }.to_value()), ("kinds", strs(&KINDS))]),
        "inv.merge" => {
            let seed = v.get("seed").truthy();
            let mut scans: Vec<&Value> = v.get("scans").as_arr().iter().collect();
            scans.sort_by_key(|s| scan_time(s));
            let (mut added, mut merged, mut offline): (Vec<String>, usize, usize) = (Vec::new(), 0, 0);
            for s in scans {
                let r = merge(&mut inv, s, now, seed);
                if r.merged {
                    merged += 1;
                }
                offline += r.offline;
                added.extend(r.added);
            }
            let new_ids: Vec<Value> = added.iter().filter(|id| inv.find(id).map(|i| inv.devices[i].is_new).unwrap_or(false)).map(|id| Value::from(id.clone())).collect();
            obj(vec![
                ("inventory", inv.to_value()),
                ("merged", merged.into()),
                ("added", Value::Arr(added.into_iter().map(Value::from).collect())),
                ("new", Value::Arr(new_ids)),
                ("offline", offline.into()),
            ])
        }
        "inv.list" => list(&inv, &Query::from_value(v)),
        "inv.details" => details(&inv, v.get("id").str_or("")),
        "inv.find" => {
            // A device by network and IP, or MAC, for links from Discovery and Topology.
            let key = v.get("network").str_or("");
            let mac = s_opt(v, "mac").map(|m| m.to_ascii_lowercase());
            let ip = v.get("ip").as_str().and_then(ipv4::parse_ipv4);
            let hit = inv
                .devices
                .iter()
                .find(|r| r.net == key && mac.is_some() && r.mac == mac)
                .or_else(|| inv.devices.iter().find(|r| r.net == key && Some(r.ip) == ip))
                .or_else(|| inv.devices.iter().find(|r| Some(r.ip) == ip));
            obj(vec![("id", hit.map(|r| r.id.clone()).into())])
        }
        "inv.edit" => {
            let ok = edit(&mut inv, v, now);
            obj(vec![("ok", ok.into()), ("inventory", inv.to_value())])
        }
        "inv.forget" => {
            let ok = forget(&mut inv, v.get("id").str_or(""));
            obj(vec![("ok", ok.into()), ("inventory", inv.to_value())])
        }
        "inv.markSeen" => {
            let n = mark_seen(&mut inv, v.get("ids").as_arr(), now);
            obj(vec![("marked", n.into()), ("inventory", inv.to_value())])
        }
        "inv.export" => {
            let idx = idx_of(&inv, v);
            let tz = v.get("tzOffsetMin").as_i64().unwrap_or(0);
            let text = match v.get("format").str_or("json") {
                "csv" => csv(&inv, &idx, tz),
                "html" => html(&inv, &idx, v.get("title").str_or("Device Inventory"), v.get("generated").str_or(""), tz),
                _ => json_file(&inv, &idx, now, v.get("appVersion").str_or(""), app_core_version),
            };
            obj(vec![("text", text.into()), ("count", idx.len().into())])
        }
        "inv.import" => match import(&mut inv, v.get("text").str_or("")) {
            Ok((added, updated)) => obj(vec![("ok", true.into()), ("added", added.into()), ("updated", updated.into()), ("inventory", inv.to_value())]),
            Err(m) => obj(vec![("ok", false.into()), ("message", m.into())]),
        },
        _ => return None,
    };
    Some(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn scan(t: i64, range: &str, devices: &str) -> Value {
        parse(&format!(
            r#"{{"mode":"scan","running":false,"cancelled":false,"phase":"done","range":"{range}","startedAt":{s},"finishedAt":{t},"platform":"Android 15 (API 35)",
            "network":{{"id":"wlan0|192.168.1.0/24","label":"Wi-Fi · wlan0 · 192.168.1.0/24","interface":"wlan0","subnet":"192.168.1.0/24","transport":"Wi-Fi","gateway":"192.168.1.1"}},
            "devices":{devices}}}"#,
            s = t - 1000
        ))
        .unwrap()
    }

    const A: &str = r#"[
      {"ip":"192.168.1.1","reachability":"reachable","method":"TCP port 80 open","rttMs":2,"names":[{"name":"router.lan","source":"Reverse DNS"}],"isGateway":true},
      {"ip":"192.168.1.20","reachability":"reachable","method":"TCP port 62078 refused (host is up)","rttMs":9,"names":[]},
      {"ip":"192.168.1.30","reachability":"reachable","method":"TCP port 445 open","names":[{"name":"DESKTOP-1","source":"NetBIOS"}],"mac":"00:1a:2b:3c:4d:5e","macSource":"NetBIOS node status"},
      {"ip":"192.168.1.40","reachability":"mdns_only","names":[{"name":"printer.local","source":"mDNS"}],"services":["_ipp._tcp"]},
      {"ip":"192.168.1.50","reachability":"reachable","method":"TCP port 80 open","isSelf":true}
    ]"#;

    fn inv_after(scans: &[Value], seed: bool) -> Inventory {
        let mut inv = Inventory { next_id: 1, ..Default::default() };
        for s in scans {
            merge(&mut inv, s, 1, seed);
        }
        inv
    }

    fn by_ip<'a>(inv: &'a Inventory, ip: &str) -> &'a Rec {
        inv.devices.iter().find(|r| ipv4::format(r.ip) == ip).unwrap()
    }

    #[test]
    fn first_scan_builds_records_and_nothing_is_new() {
        let inv = inv_after(&[scan(10_000, "192.168.1.0/24", A)], false);
        assert_eq!(inv.devices.len(), 5);
        assert!(inv.devices.iter().all(|r| !r.is_new && r.online && r.times_seen == 1));
        assert_eq!(by_ip(&inv, "192.168.1.1").kind(), "Router");
        assert_eq!(by_ip(&inv, "192.168.1.20").kind(), "Phone or tablet");
        assert_eq!(by_ip(&inv, "192.168.1.30").kind(), "Computer");
        assert_eq!(by_ip(&inv, "192.168.1.40").kind(), "Printer");
        assert_eq!(by_ip(&inv, "192.168.1.50").kind(), "Phone or tablet");
        assert_eq!(by_ip(&inv, "192.168.1.50").title(), "This device");
        assert_eq!(by_ip(&inv, "192.168.1.30").matched_by, "ip");
        assert_eq!(inv.nets.len(), 1);
    }

    #[test]
    fn same_scan_is_merged_once() {
        let s = scan(10_000, "192.168.1.0/24", A);
        let mut inv = inv_after(&[s.clone()], false);
        let r = merge(&mut inv, &s, 1, false);
        assert!(!r.merged);
        assert!(inv.devices.iter().all(|r| r.times_seen == 1));
    }

    #[test]
    fn second_scan_marks_new_offline_and_moved() {
        let first = scan(10_000, "192.168.1.0/24", A);
        let second = scan(
            20_000,
            "192.168.1.0/24",
            r#"[
          {"ip":"192.168.1.1","reachability":"reachable","method":"TCP port 80 open","isGateway":true},
          {"ip":"192.168.1.31","reachability":"reachable","method":"TCP port 445 open","names":[{"name":"DESKTOP-1","source":"NetBIOS"}],"mac":"00:1A:2B:3C:4D:5E","macSource":"NetBIOS node status"},
          {"ip":"192.168.1.60","reachability":"reachable","method":"TCP port 80 open"},
          {"ip":"192.168.1.50","reachability":"reachable","isSelf":true}
        ]"#,
        );
        let inv = inv_after(&[first, second], false);
        let pc = by_ip(&inv, "192.168.1.31");
        assert_eq!(pc.matched_by, "mac");
        assert_eq!(pc.times_seen, 2);
        assert!(pc.history.iter().any(|(_, t)| t == "IP address changed from 192.168.1.30 to 192.168.1.31"));
        assert_eq!(pc.ips.len(), 2);
        let newd = by_ip(&inv, "192.168.1.60");
        assert!(newd.is_new && newd.online);
        let phone = by_ip(&inv, "192.168.1.20");
        assert!(!phone.online);
        assert_eq!(phone.last_seen, 10_000);
        assert_eq!(phone.last_checked, 20_000);
        assert!(phone.history.iter().any(|(_, t)| t == "Not found in a scan of its network"));
        assert_eq!(inv.devices.len(), 6);
    }

    #[test]
    fn seeded_results_are_not_new() {
        let first = scan(10_000, "192.168.1.0/24", A);
        let second = scan(20_000, "192.168.1.0/24", r#"[{"ip":"192.168.1.70","reachability":"reachable","method":"TCP port 80 open"}]"#);
        let inv = inv_after(&[first, second], true);
        assert!(!by_ip(&inv, "192.168.1.70").is_new);
    }

    #[test]
    fn different_mac_on_same_ip_is_another_device() {
        let a = scan(10_000, "192.168.1.0/24", r#"[{"ip":"192.168.1.30","reachability":"reachable","mac":"00:1a:2b:3c:4d:5e","macSource":"NetBIOS node status"}]"#);
        let b = scan(20_000, "192.168.1.0/24", r#"[{"ip":"192.168.1.30","reachability":"reachable","mac":"00:99:2b:3c:4d:5e","macSource":"NetBIOS node status"}]"#);
        let inv = inv_after(&[a, b], false);
        assert_eq!(inv.devices.len(), 2);
        assert!(inv.devices.iter().any(|r| !r.online && r.mac.as_deref() == Some("00:1a:2b:3c:4d:5e")));
        assert!(inv.devices.iter().any(|r| r.online && r.is_new));
    }

    #[test]
    fn refresh_marks_only_checked_devices() {
        let first = scan(10_000, "192.168.1.0/24", A);
        let mut refresh = scan(20_000, "192.168.1.0/24", r#"[{"ip":"192.168.1.20","reachability":"not_responding"},{"ip":"192.168.1.1","reachability":"reachable","isGateway":true}]"#);
        refresh.set("mode", "refresh".into());
        let inv = inv_after(&[first, refresh], false);
        assert!(!by_ip(&inv, "192.168.1.20").online);
        assert!(by_ip(&inv, "192.168.1.30").online, "not checked, so still as before");
        assert_eq!(by_ip(&inv, "192.168.1.1").times_seen, 2);
    }

    #[test]
    fn cancelled_scan_marks_nobody_offline() {
        let first = scan(10_000, "192.168.1.0/24", A);
        let mut c = scan(20_000, "192.168.1.0/24", "[]");
        c.set("cancelled", true.into());
        let inv = inv_after(&[first, c], false);
        assert!(inv.devices.iter().all(|r| r.online));
    }

    #[test]
    fn running_scan_is_ignored_and_public_addresses_skipped() {
        let mut s = scan(10_000, "192.168.1.0/24", A);
        s.set("running", true.into());
        assert!(inv_after(&[s], false).devices.is_empty());
        let p = scan(10_000, "192.168.1.0/24", r#"[{"ip":"8.8.8.8","reachability":"reachable"}]"#);
        assert!(inv_after(&[p], false).devices.is_empty());
    }

    #[test]
    fn list_search_filter_sort() {
        let second = scan(20_000, "192.168.1.0/24", r#"[{"ip":"192.168.1.60","reachability":"reachable","method":"TCP port 80 open"},{"ip":"192.168.1.1","reachability":"reachable","isGateway":true}]"#);
        let mut inv = inv_after(&[scan(10_000, "192.168.1.0/24", A), second], false);
        let q = |j: &str| Query::from_value(&parse(j).unwrap());
        let l = list(&inv, &q(r#"{"text":"desktop"}"#));
        assert_eq!(l.get("shown").as_u32(), Some(1));
        let l = list(&inv, &q(r#"{"filters":{"new":true}}"#));
        assert_eq!(l.get("items").as_arr()[0].get("ip").as_str(), Some("192.168.1.60"));
        assert_eq!(l.get("counts").get("new").as_u32(), Some(1));
        assert_eq!(l.get("counts").get("offline").as_u32(), Some(4));
        let l = list(&inv, &q(r#"{"filters":{"kinds":["Printer"]}}"#));
        assert_eq!(l.get("shown").as_u32(), Some(1));
        let l = list(&inv, &q(r#"{"sort":"ip"}"#));
        assert_eq!(l.get("items").as_arr()[0].get("ip").as_str(), Some("192.168.1.1"));
        let l = list(&inv, &q(r#"{"filters":{"hasMac":true}}"#));
        assert_eq!(l.get("shown").as_u32(), Some(1));
        let gw = by_ip(&inv, "192.168.1.1").id.clone();
        edit(&mut inv, &parse(&format!(r#"{{"id":"{gw}","label":"Main router","kind":"Router","notes":"In the hall"}}"#)).unwrap(), 30_000);
        let l = list(&inv, &q(r#"{"filters":{"hasLabel":true},"text":"hall"}"#));
        assert_eq!(l.get("items").as_arr()[0].get("title").as_str(), Some("Main router"));
        assert_eq!(mark_seen(&mut inv, &[], 40_000), 1);
        assert!(inv.devices.iter().all(|r| !r.is_new));
    }

    #[test]
    fn details_tag_every_value() {
        let inv = inv_after(&[scan(10_000, "192.168.1.0/24", A)], false);
        let id = by_ip(&inv, "192.168.1.30").id.clone();
        let d = details(&inv, &id);
        let rows: Vec<&Value> = d.get("sections").as_arr().iter().flat_map(|s| s.get("rows").as_arr()).collect();
        assert!(rows.iter().all(|r| ["verified", "inferred", "unavailable", "yours"].contains(&r.get("tag").str_or(""))));
        let m = rows.iter().find(|r| r.get("label").as_str() == Some("Manufacturer")).unwrap();
        assert_eq!(m.get("tag").as_str(), Some("unavailable"));
        assert_eq!(d.get("kind").get("tag").as_str(), Some("inferred"));
        assert!(details(&inv, "nope").is_null());
    }

    #[test]
    fn edit_forget_and_kind_back_to_auto() {
        let mut inv = inv_after(&[scan(10_000, "192.168.1.0/24", A)], false);
        let id = by_ip(&inv, "192.168.1.20").id.clone();
        assert!(edit(&mut inv, &parse(&format!(r#"{{"id":"{id}","label":"Javed's phone","kind":"Phone or tablet","notes":"x"}}"#)).unwrap(), 5));
        assert_eq!(inv.devices[inv.find(&id).unwrap()].kind_user.as_deref(), Some("Phone or tablet"));
        edit(&mut inv, &parse(&format!(r#"{{"id":"{id}","label":"Javed's phone","kind":"auto","notes":"x"}}"#)).unwrap(), 6);
        assert!(inv.devices[inv.find(&id).unwrap()].kind_user.is_none());
        assert!(forget(&mut inv, &id));
        assert!(inv.find(&id).is_none());
    }

    #[test]
    fn export_and_import_round_trip() {
        let mut inv = inv_after(&[scan(10_000, "192.168.1.0/24", A)], false);
        let pc = by_ip(&inv, "192.168.1.30").id.clone();
        edit(&mut inv, &parse(&format!(r#"{{"id":"{pc}","label":"=cmd","notes":"desk, \"left\""}}"#)).unwrap(), 2);
        let all: Vec<usize> = (0..inv.devices.len()).collect();
        let c = csv(&inv, &all, -300);
        assert!(c.starts_with('\u{feff}'));
        assert!(c.contains("\"'=cmd\""), "formula prefixed");
        assert!(c.contains("\"desk, \"\"left\"\"\""));
        assert!(c.contains("1969-12-31T19:00:10-05:00"));
        assert_eq!(c.matches("\r\n").count(), 6);
        let h = html(&inv, &all, "Device Inventory", "now", 0);
        assert!(h.contains("&#39;") || h.contains("=cmd"));
        assert!(!h.contains("<script"));
        let j = json_file(&inv, &all, 99, "0.6.0", "0.6.0");
        let mut other = Inventory { next_id: 1, ..Default::default() };
        assert_eq!(import(&mut other, &j), Ok((5, 0)));
        assert_eq!(other.devices.iter().find(|r| r.label == "=cmd").map(|r| ipv4::format(r.ip)), Some("192.168.1.30".into()));
        // Importing again updates, never duplicates.
        assert_eq!(import(&mut other, &j), Ok((0, 5)));
        assert_eq!(other.devices.len(), 5);
        assert!(import(&mut other, "{\"a\":1}").is_err());
        assert!(import(&mut other, "not json").is_err());
    }

    #[test]
    fn value_round_trip() {
        let inv = inv_after(&[scan(10_000, "192.168.1.0/24", A)], false);
        let back = Inventory::from_value(&parse(&inv.to_value().to_json()).unwrap());
        assert_eq!(back, inv);
    }

    #[test]
    fn iso_times() {
        assert_eq!(iso(0, 0), "");
        assert_eq!(iso(1_767_034_800_000, 0), "2025-12-29T19:00:00Z");
        assert_eq!(iso(1_767_034_800_000, -300), "2025-12-29T14:00:00-05:00");
        assert_eq!(iso(951_782_400_000, 330), "2000-02-29T05:30:00+05:30");
    }

    #[test]
    fn abi_ops() {
        let s = scan(10_000, "192.168.1.0/24", A).to_json();
        let r = call("inv.merge", &parse(&format!(r#"{{"inventory":null,"scans":[{s}]}}"#)).unwrap(), 1, "0.6.0").unwrap();
        assert_eq!(r.get("merged").as_u32(), Some(1));
        let inv = r.get("inventory").to_json();
        let f = call("inv.find", &parse(&format!(r#"{{"inventory":{inv},"network":"192.168.1.0/24","ip":"192.168.1.40"}}"#)).unwrap(), 1, "").unwrap();
        assert!(f.get("id").as_str().is_some());
        let e = call("inv.export", &parse(&format!(r#"{{"inventory":{inv},"format":"csv","query":{{"filters":{{"kinds":["Printer"]}}}}}}"#)).unwrap(), 1, "").unwrap();
        assert_eq!(e.get("count").as_u32(), Some(1));
        assert!(call("inv.nope", &Value::Null, 1, "").is_none());
    }
}
