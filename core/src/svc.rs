//! Service Monitoring (module 6, v0.9.0): checks of the services the user
//! adds, and everything about their answers. Strictly local, as Javed chose on
//! 1 January 2027 ("Just local is good enough"): a service's address must be
//! private, link-local or loopback.
//!
//! Kinds: web (HTTP, HTTPS: one GET, the answer's status line), TCP port
//! (connects), SSH (reads the server's greeting, never logs in) and DNS (asks
//! the server for an A or AAAA record).
//!
//! The core plans each check as one host action plus an "expect" rule, and
//! judges the answer by that rule ([`judge`]). The Android app's monitoring
//! service checks in the background with the app closed, where no page and
//! no WASM run: it replays the planned action and applies the same rule,
//! written out in Kotlin (MonitorStore.kt) and tested against this code's
//! answers (tests/fixtures/svc-judge.json). Everything else (status, uptime,
//! outages, response times, the list, reports) is here.
//!
//! A kept check is compact: {at, ok, ms, code, n}, n being the HTTP status.
//! The newest check of each service keeps its raw answer too (`last.data`),
//! for the detail line.

use std::fmt::Write;

use crate::inventory::{iso, readable};
use crate::ipv4;
use crate::json::{obj, Value};
use crate::wire;

pub const KINDS: [&str; 5] = ["http", "https", "tcp", "ssh", "dns"];
pub const INTERVALS: [u32; 5] = [1, 5, 15, 30, 60];
pub const TIMEOUTS: [u32; 3] = [2, 5, 10];
pub const NOTIFY: [&str; 3] = ["both", "down", "off"];
pub const MAX_SERVICES: usize = 25;
pub const MAX_NAME: usize = 60;
pub const MAX_PATH: usize = 200;
/// History kept: 30 days.
pub const KEEP_MS: i64 = 30 * 86_400_000;
pub const DAY_MS: i64 = 86_400_000;
pub const READ_BYTES: u32 = 512;
/// The DNS transaction id of every DNS check ("SV").
pub const DNS_ID: u16 = 0x5356;
pub const FORMAT: &str = "network-administrator-services";

pub fn kind_title(k: &str) -> &'static str {
    match k {
        "http" => "Web (HTTP)",
        "https" => "Web (HTTPS)",
        "tcp" => "TCP port",
        "ssh" => "SSH",
        "dns" => "DNS",
        _ => "Service",
    }
}

fn default_port(k: &str) -> u32 {
    match k {
        "http" => 80,
        "https" => 443,
        "ssh" => 22,
        "dns" => 53,
        _ => 0,
    }
}

fn valid_name(n: &str) -> bool {
    !n.is_empty() && n.len() <= 253 && n.split('.').all(|l| !l.is_empty() && l.len() <= 63 && l.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_'))
}

// ---------------------------------------------------------------- checking a service

/// {service} -> {ok, errors: {field: message}, service (cleaned)}
pub fn validate(v: &Value) -> Value {
    let s = v.get("service");
    let mut errors: Vec<(String, Value)> = Vec::new();
    let mut err = |f: &str, m: &str| errors.push((f.to_string(), m.into()));
    let kind = s.get("kind").str_or("").to_string();
    if !KINDS.contains(&kind.as_str()) {
        err("kind", "Pick a kind of service.");
    }
    let name = s.get("name").str_or("").trim().to_string();
    if name.is_empty() {
        err("name", "Give it a name.");
    } else if name.chars().count() > MAX_NAME {
        err("name", "At most 60 characters.");
    }
    let addr_text = s.get("address").str_or("").trim().to_string();
    let address = match ipv4::parse_ipv4(&addr_text) {
        Some(a) if ipv4::is_local(a) => ipv4::format(a),
        Some(_) => {
            err("address", "This is a public address. Service Monitoring checks only addresses on your local network (10.x, 172.16 to 31.x, 192.168.x).");
            addr_text.clone()
        }
        None => {
            err("address", "Type an IPv4 address, like 192.168.1.31.");
            addr_text.clone()
        }
    };
    let port = if kind == "dns" {
        53
    } else {
        let p = match &s.get("port") {
            Value::Num(n) => *n as i64,
            Value::Str(t) => t.trim().parse::<i64>().unwrap_or(-1),
            _ => default_port(&kind) as i64,
        };
        if !(1..=65535).contains(&p) {
            err("port", "A port from 1 to 65535.");
            0
        } else {
            p as u32
        }
    };
    let mut path = s.get("path").str_or("/").trim().to_string();
    if path.is_empty() {
        path = "/".into();
    }
    if kind == "http" || kind == "https" {
        if !path.starts_with('/') || path.len() > MAX_PATH || !path.bytes().all(|b| b.is_ascii_graphic()) {
            err("path", "A path that starts with /, with no spaces, at most 200 characters.");
        }
    } else {
        path = "/".into();
    }
    let dns_name = s.get("dnsName").str_or("").trim().trim_end_matches('.').to_ascii_lowercase();
    let mut dns_type = s.get("dnsType").str_or("A").to_string();
    if kind == "dns" {
        if !valid_name(&dns_name) {
            err("dnsName", "Type a name to look up, like nas.lan.");
        }
        if dns_type != "A" && dns_type != "AAAA" {
            dns_type = "A".into();
        }
    }
    let pick = |key: &str, allowed: &[u32], d: u32| -> u32 {
        let n = s.get(key).as_f64().map(|x| x as u32).or_else(|| s.get(key).as_str().and_then(|t| t.parse().ok())).unwrap_or(d);
        if allowed.contains(&n) {
            n
        } else {
            d
        }
    };
    let interval = pick("intervalMin", &INTERVALS, 5);
    let timeout = pick("timeoutS", &TIMEOUTS, 5);
    let down_after = pick("downAfter", &[1, 2, 3], 2);
    let notify = s.get("notify").str_or("both");
    let notify = if NOTIFY.contains(&notify) { notify } else { "both" };
    let ok = errors.is_empty();
    let clean = obj(vec![
        ("id", s.get("id").clone()),
        ("name", name.into()),
        ("kind", kind.clone().into()),
        ("address", address.into()),
        ("port", port.into()),
        ("path", path.into()),
        ("dnsName", if kind == "dns" { dns_name.into() } else { "".into() }),
        ("dnsType", if kind == "dns" { dns_type.into() } else { "A".into() }),
        ("intervalMin", interval.into()),
        ("timeoutS", timeout.into()),
        ("downAfter", down_after.into()),
        ("notify", notify.into()),
        ("paused", s.get("paused").truthy().into()),
        ("createdAt", s.get("createdAt").clone()),
    ]);
    obj(vec![("ok", ok.into()), ("errors", Value::Obj(errors)), ("service", clean)])
}

/// What a service checks, in words: "http://192.168.1.31:5000/", "nas.lan (A) at 192.168.1.1".
pub fn target(s: &Value) -> String {
    let kind = s.get("kind").str_or("");
    let a = s.get("address").str_or("");
    let port = s.get("port").as_u32().unwrap_or(0);
    match kind {
        "http" | "https" => {
            let std = (kind == "http" && port == 80) || (kind == "https" && port == 443);
            format!("{kind}://{a}{}{}", if std { String::new() } else { format!(":{port}") }, s.get("path").str_or("/"))
        }
        "dns" => format!("{} ({}) at {a}", s.get("dnsName").str_or(""), s.get("dnsType").str_or("A")),
        _ => format!("{a}:{port}"),
    }
}

// ---------------------------------------------------------------- plan and judge

/// {service} -> {action, expect}. The caller gives the action an id.
pub fn plan(s: &Value) -> Value {
    let kind = s.get("kind").str_or("tcp");
    let ip = s.get("address").str_or("");
    let port = s.get("port").as_u32().unwrap_or(0);
    let timeout_ms = s.get("timeoutS").as_u32().unwrap_or(5).clamp(1, 10) * 1000;
    let svc = |proto: &str, send: Option<String>, read: u32| {
        let mut a = obj(vec![
            ("kind", "svc".into()),
            ("purpose", "service monitoring".into()),
            ("ip", ip.into()),
            ("port", port.into()),
            ("proto", proto.into()),
            ("tls", (proto == "https").into()),
            ("readBytes", read.into()),
            ("timeoutMs", timeout_ms.into()),
        ]);
        if let Some(b) = send {
            a.set("send", b.into());
        }
        a
    };
    match kind {
        "http" | "https" => {
            let std = (kind == "http" && port == 80) || (kind == "https" && port == 443);
            let host = if std { ip.to_string() } else { format!("{ip}:{port}") };
            let req = format!(
                "GET {} HTTP/1.1\r\nHost: {host}\r\nUser-Agent: NetworkAdministrator/{} (service check)\r\nAccept: */*\r\nConnection: close\r\n\r\n",
                s.get("path").str_or("/"),
                crate::VERSION
            );
            obj(vec![("action", svc(kind, Some(wire::b64_encode(req.as_bytes())), READ_BYTES)), ("expect", obj(vec![("type", "http".into()), ("below", 500u32.into())]))])
        }
        "ssh" => obj(vec![("action", svc("banner", None, 255)), ("expect", obj(vec![("type", "prefix".into()), ("prefix", "SSH-".into())]))]),
        "dns" => {
            let qtype = if s.get("dnsType").as_str() == Some("AAAA") { wire::TYPE_AAAA } else { wire::TYPE_A };
            let q = wire::query(DNS_ID, s.get("dnsName").str_or("invalid"), qtype, false, true).unwrap_or_default();
            let action = obj(vec![
                ("kind", "udp".into()),
                ("purpose", "service monitoring DNS".into()),
                ("multicast", false.into()),
                ("listenMs", timeout_ms.min(5000).into()),
                ("sends", Value::Arr(vec![obj(vec![("ip", ip.into()), ("port", 53u32.into()), ("data", wire::b64_encode(&q).into())])])),
            ]);
            obj(vec![("action", action), ("expect", obj(vec![("type", "dns".into()), ("id", (DNS_ID as u32).into()), ("server", ip.into())]))])
        }
        _ => obj(vec![("action", svc("tcp", None, 0)), ("expect", obj(vec![("type", "connect".into())]))]),
    }
}

fn error_code(e: &str) -> &'static str {
    let e = e.to_ascii_lowercase();
    if e.contains("timeout") || e.contains("timed out") {
        "timeout"
    } else if e.contains("refused") || e.contains("reset") {
        "refused"
    } else if e.contains("unreachable") || e.contains("no route") || e.contains("ehostunreach") || e.contains("enetunreach") {
        "unreachable"
    } else {
        "error"
    }
}

/// Judge one answer by the plan's rule. {expect, result, ms} -> {ok, ms, code, n?, data?, error?}
/// `ms` is the caller's own time from start to answer, used when the host gives none.
/// The same rules, in the same order, are in MonitorStore.judge (Kotlin).
pub fn judge(expect: &Value, r: &Value, wall_ms: f64) -> Value {
    let t = expect.get("type").str_or("connect");
    let round = |x: f64| (x.max(0.0) * 10.0).round() / 10.0;
    let out = |ok: bool, ms: Option<f64>, code: &str| obj(vec![("ok", ok.into()), ("ms", ms.map(round).map(Value::Num).unwrap_or(Value::Null)), ("code", code.into())]);
    if t == "dns" {
        if !r.get("ok").truthy() {
            let mut o = out(false, None, "error");
            o.set("error", r.get("error").str_or("not sent").into());
            return o;
        }
        let server = expect.get("server").str_or("");
        let id = expect.get("id").as_u32().unwrap_or(DNS_ID as u32) as u16;
        for p in r.get("packets").as_arr() {
            if p.get("ip").as_str() != Some(server) {
                continue;
            }
            let Some(m) = p.get("data").as_str().and_then(wire::b64_decode) else { continue };
            if m.len() < 12 || !wire::is_response(&m) || wire::id(&m) != Some(id) {
                continue;
            }
            let ms = p.get("rttMs").as_f64().or(Some(wall_ms));
            let rc = wire::rcode(&m).unwrap_or(2);
            let an = u16::from_be_bytes([m[6], m[7]]);
            let mut o = if rc == 0 && an > 0 { out(true, ms, "answered") } else if rc == 3 || (rc == 0 && an == 0) { out(false, ms, "no-name") } else { out(false, ms, "dns-error") };
            o.set("data", p.get("data").clone());
            return o;
        }
        return out(false, None, "timeout");
    }
    if !r.get("ok").truthy() {
        let e = r.get("error").str_or("");
        let mut o = out(false, None, error_code(e));
        if error_code(e) == "error" {
            o.set("error", e.into());
        }
        return o;
    }
    let rtt = r.get("rttMs").as_f64().or(Some(wall_ms));
    let first = r.get("firstMs").as_f64().or(rtt);
    let data64 = r.get("data").str_or("");
    let data = wire::b64_decode(data64).unwrap_or_default();
    let with_data = |mut o: Value| {
        if !data64.is_empty() {
            o.set("data", data64.into());
        }
        o
    };
    match t {
        "prefix" => {
            let prefix = expect.get("prefix").str_or("");
            if data.is_empty() {
                out(false, rtt, "closed")
            } else if data.starts_with(prefix.as_bytes()) {
                with_data(out(true, first, "answered"))
            } else {
                with_data(out(false, first, "unexpected"))
            }
        }
        "http" => {
            if data.is_empty() {
                return out(false, rtt, "closed");
            }
            let status = http_status(&data);
            match status {
                Some(n) => {
                    let below = expect.get("below").as_u32().unwrap_or(500);
                    let mut o = with_data(if n < below { out(true, first, "answered") } else { out(false, first, "http-error") });
                    o.set("n", n.into());
                    o
                }
                None => with_data(out(false, first, "unexpected")),
            }
        }
        _ => out(true, rtt, "answered"),
    }
}

/// The status code of "HTTP/1.x NNN ...", or None.
pub fn http_status(d: &[u8]) -> Option<u32> {
    if d.len() < 12 || !d.starts_with(b"HTTP/1.") || d[8] != b' ' {
        return None;
    }
    let c = &d[9..12];
    if !c.iter().all(|b| b.is_ascii_digit()) {
        return None;
    }
    Some(((c[0] - b'0') as u32) * 100 + ((c[1] - b'0') as u32) * 10 + (c[2] - b'0') as u32)
}

fn first_line(d: &[u8], max: usize) -> String {
    let line: String = d.iter().take_while(|&&b| b != b'\r' && b != b'\n').map(|&b| if (0x20..0x7f).contains(&b) { b as char } else { '?' }).collect();
    line.chars().take(max).collect()
}

/// The detail line of a check: "200 OK", "Timed out after 5 s", "nas.lan is 192.168.1.31".
pub fn detail(s: &Value, c: &Value) -> String {
    let code = c.get("code").str_or("");
    let kind = s.get("kind").str_or("");
    let data = c.get("data").as_str().and_then(wire::b64_decode).unwrap_or_default();
    match code {
        "answered" => match kind {
            "tcp" => "Port open".into(),
            "ssh" => {
                if data.is_empty() {
                    "SSH server answered".into()
                } else {
                    first_line(&data, 60)
                }
            }
            "http" | "https" => {
                if data.len() > 9 {
                    first_line(&data[9..], 60)
                } else {
                    format!("HTTP {}", c.get("n").as_u32().unwrap_or(0))
                }
            }
            "dns" => {
                let qtype = if s.get("dnsType").as_str() == Some("AAAA") { wire::TYPE_AAAA } else { wire::TYPE_A };
                let answers: Vec<String> = wire::parse(&data).into_iter().filter(|x| x.rtype == qtype).filter_map(|x| x.data).collect();
                let name = s.get("dnsName").str_or("");
                if answers.is_empty() {
                    format!("Answered for {name}")
                } else {
                    format!("{name} is {}", answers.join(", "))
                }
            }
            _ => "Answered".into(),
        },
        "timeout" => format!("Timed out after {} s", s.get("timeoutS").as_u32().unwrap_or(5)),
        "refused" => "Connection refused".into(),
        "unreachable" => "Host unreachable".into(),
        "closed" => "Connected, but it sent no answer".into(),
        "unexpected" => match kind {
            "ssh" => {
                if data.is_empty() {
                    "Not an SSH server".into()
                } else {
                    format!("Not an SSH server: {}", first_line(&data, 40))
                }
            }
            _ => "Not a web server's answer".into(),
        },
        "http-error" => {
            if data.len() > 9 {
                format!("Server error: {}", first_line(&data[9..], 50))
            } else {
                format!("Server error {}", c.get("n").as_u32().unwrap_or(0))
            }
        }
        "no-name" => format!("The server does not know {}", s.get("dnsName").str_or("the name")),
        "dns-error" => "The DNS server answered with an error".into(),
        _ => match c.get("error").as_str() {
            Some(e) if !e.is_empty() => format!("Not checked: {e}"),
            _ => "Not checked".into(),
        },
    }
}

// ---------------------------------------------------------------- status, uptime, outages

struct Check {
    at: i64,
    ok: bool,
    ms: Option<f64>,
    code: String,
}

fn checks_of(list: &Value) -> Vec<Check> {
    let mut v: Vec<Check> = list
        .as_arr()
        .iter()
        .filter_map(|c| {
            Some(Check { at: c.get("at").as_i64()?, ok: c.get("ok").truthy(), ms: c.get("ms").as_f64(), code: c.get("code").str_or("").to_string() })
        })
        .collect();
    v.sort_by_key(|c| c.at);
    v
}

fn uptime(l: &[Check], now: i64, window: i64) -> Option<f64> {
    let w: Vec<&Check> = l.iter().filter(|c| c.at >= now - window).collect();
    if w.is_empty() {
        return None;
    }
    let ok = w.iter().filter(|c| c.ok).count() as f64;
    Some((1000.0 * ok / w.len() as f64).round() / 10.0)
}

/// An outage starts at the first of `downAfter` failed checks in a row and ends at the next answer.
fn outages(l: &[Check], down_after: usize) -> Vec<(i64, Option<i64>, String)> {
    let mut out = Vec::new();
    let mut run = 0usize;
    let mut start: Option<(i64, String)> = None;
    for (i, c) in l.iter().enumerate() {
        if !c.ok {
            run += 1;
            if run == down_after {
                let f = &l[i + 1 - down_after];
                start = Some((f.at, f.code.clone()));
            }
        } else {
            if let Some((s, code)) = start.take() {
                out.push((s, Some(c.at), code));
            }
            run = 0;
        }
    }
    if let Some((s, code)) = start {
        out.push((s, None, code));
    }
    out
}

/// {service, checks, last, now} -> status, since, uptime 24 h / 7 d / 30 d, times, outages, recent, day.
pub fn stats(s: &Value, list: &Value, last: &Value, now: i64) -> Value {
    let l = checks_of(list);
    let down_after = s.get("downAfter").as_u32().unwrap_or(2).max(1) as usize;
    let fails = l.iter().rev().take_while(|c| !c.ok).count();
    let status = if s.get("paused").truthy() {
        "paused"
    } else if l.is_empty() {
        "waiting"
    } else if fails >= down_after {
        "down"
    } else {
        "up"
    };
    let outs = outages(&l, down_after);
    let since = match status {
        "down" => outs.last().map(|o| o.0),
        "up" => outs.last().and_then(|o| o.1).or(l.first().map(|c| c.at)),
        _ => None,
    };
    let day: Vec<&Check> = l.iter().filter(|c| c.at >= now - DAY_MS).collect();
    let times: Vec<f64> = day.iter().filter(|c| c.ok).filter_map(|c| c.ms).collect();
    let avg = (!times.is_empty()).then(|| (times.iter().sum::<f64>() / times.len() as f64).round());
    let minv = times.iter().cloned().fold(None, |m: Option<f64>, x| Some(m.map_or(x, |m| m.min(x))));
    let maxv = times.iter().cloned().fold(None, |m: Option<f64>, x| Some(m.map_or(x, |m| m.max(x))));
    let num = |x: Option<f64>| x.map(|v| Value::Num(v.round())).unwrap_or(Value::Null);
    let last_at = last.get("at").as_i64();
    let recent: Vec<Value> = list
        .as_arr()
        .iter()
        .rev()
        .take(8)
        .map(|c| {
            // The newest check has its raw answer in `last`: its detail is the full one.
            let full = if c.get("at").as_i64() == last_at && last_at.is_some() { last } else { c };
            obj(vec![("at", c.get("at").clone()), ("ok", c.get("ok").clone()), ("ms", c.get("ms").clone()), ("code", c.get("code").clone()), ("detail", detail(s, full).into())])
        })
        .collect();
    let last_v = l.last().map(|c| {
        let full = if Some(c.at) == last_at { last.clone() } else { obj(vec![("at", c.at.into()), ("ok", c.ok.into()), ("ms", c.ms.map(Value::Num).unwrap_or(Value::Null)), ("code", c.code.clone().into())]) };
        let d = detail(s, &full);
        obj(vec![("at", c.at.into()), ("ok", c.ok.into()), ("ms", c.ms.map(Value::Num).unwrap_or(Value::Null)), ("code", c.code.clone().into()), ("detail", d.into())])
    });
    obj(vec![
        ("status", status.into()),
        ("fails", fails.into()),
        ("since", since.map(Value::from).unwrap_or(Value::Null)),
        ("last", last_v.unwrap_or(Value::Null)),
        ("up24", uptime(&l, now, DAY_MS).map(Value::Num).unwrap_or(Value::Null)),
        ("up7", uptime(&l, now, 7 * DAY_MS).map(Value::Num).unwrap_or(Value::Null)),
        ("up30", uptime(&l, now, 30 * DAY_MS).map(Value::Num).unwrap_or(Value::Null)),
        ("avg", num(avg)),
        ("min", num(minv)),
        ("max", num(maxv)),
        (
            "outages",
            Value::Arr(
                outs.iter()
                    .rev()
                    .map(|(a, b, code)| {
                        let reason = detail(s, &obj(vec![("code", code.clone().into())]));
                        obj(vec![("start", (*a).into()), ("end", b.map(Value::from).unwrap_or(Value::Null)), ("reason", reason.into())])
                    })
                    .collect(),
            ),
        ),
        ("recent", Value::Arr(recent)),
        ("day", Value::Arr(day.iter().map(|c| obj(vec![("at", c.at.into()), ("ok", c.ok.into()), ("ms", c.ms.map(Value::Num).unwrap_or(Value::Null))])).collect())),
        ("target", target(s).into()),
        ("kindTitle", kind_title(s.get("kind").str_or("")).into()),
    ])
}

// ---------------------------------------------------------------- the list

fn status_rank(st: &str) -> u32 {
    match st {
        "down" => 0,
        "up" => 1,
        "waiting" => 2,
        _ => 3,
    }
}

/// {state, now, filter, sort} -> {items: [{service, stats (without day and recent)}], counts}
pub fn list(v: &Value) -> Value {
    let st = v.get("state");
    let now = v.get("now").as_i64().unwrap_or(0);
    let filter = v.get("filter").str_or("all");
    let mut items: Vec<(Value, Value)> = st
        .get("services")
        .as_arr()
        .iter()
        .map(|s| {
            let id = s.get("id").str_or("");
            let mut x = stats(s, st.get("checks").get(id), st.get("last").get(id), now);
            x.set("day", Value::Null);
            x.set("recent", Value::Null);
            x.set("outages", Value::Null);
            (s.clone(), x)
        })
        .collect();
    let mut counts = [0usize; 4];
    for (_, x) in &items {
        counts[status_rank(x.get("status").str_or("paused")) as usize] += 1;
    }
    let total = items.len();
    if filter != "all" {
        items.retain(|(_, x)| x.get("status").as_str() == Some(filter));
    }
    let name = |s: &Value| s.get("name").str_or("").to_lowercase();
    let f = |x: &Value, k: &str, d: f64| x.get(k).as_f64().unwrap_or(d);
    match v.get("sort").str_or("status") {
        "name" => items.sort_by_key(|a| name(&a.0)),
        "time" => items.sort_by(|a, b| f(&b.1, "avg", -1.0).partial_cmp(&f(&a.1, "avg", -1.0)).unwrap_or(std::cmp::Ordering::Equal).then(name(&a.0).cmp(&name(&b.0)))),
        "uptime" => items.sort_by(|a, b| f(&a.1, "up24", 101.0).partial_cmp(&f(&b.1, "up24", 101.0)).unwrap_or(std::cmp::Ordering::Equal).then(name(&a.0).cmp(&name(&b.0)))),
        _ => items.sort_by(|a, b| status_rank(a.1.get("status").str_or("")).cmp(&status_rank(b.1.get("status").str_or(""))).then(name(&a.0).cmp(&name(&b.0)))),
    }
    obj(vec![
        ("items", Value::Arr(items.into_iter().map(|(s, x)| obj(vec![("service", s), ("stats", x)])).collect())),
        ("counts", obj(vec![("all", total.into()), ("down", counts[0].into()), ("up", counts[1].into()), ("waiting", counts[2].into()), ("paused", counts[3].into())])),
    ])
}

// ---------------------------------------------------------------- keeping checks

/// Add a check to the state (the page's own monitoring, through the computer agent).
/// {state, id, check, now} -> {state, change: "down" | "up" | null, notify}
/// Drops checks older than 30 days. The Android monitoring service does the
/// same in MonitorStore.record (Kotlin).
pub fn record(v: &Value) -> Value {
    let mut st = v.get("state").clone();
    let id = v.get("id").str_or("").to_string();
    let now = v.get("now").as_i64().unwrap_or(0);
    let check = v.get("check");
    let Some(s) = st.get("services").as_arr().iter().find(|s| s.get("id").as_str() == Some(id.as_str())).cloned() else {
        return obj(vec![("state", st), ("change", Value::Null), ("notify", false.into())]);
    };
    let before = stats(&s, st.get("checks").get(&id), st.get("last").get(&id), now).get("status").str_or("").to_string();
    let compact = obj(vec![
        ("at", check.get("at").clone()),
        ("ok", check.get("ok").clone()),
        ("ms", check.get("ms").clone()),
        ("code", check.get("code").clone()),
        ("n", check.get("n").clone()),
    ]);
    let mut list: Vec<Value> = st.get("checks").get(&id).as_arr().iter().filter(|c| c.get("at").as_i64().unwrap_or(0) >= now - KEEP_MS).cloned().collect();
    list.push(compact);
    if st.get("checks").is_null() {
        st.set("checks", Value::Obj(Vec::new()));
    }
    if st.get("last").is_null() {
        st.set("last", Value::Obj(Vec::new()));
    }
    if let Some(c) = st.get_mut("checks") {
        c.set(&id, Value::Arr(list));
    }
    if let Some(l) = st.get_mut("last") {
        l.set(&id, check.clone());
    }
    let after = stats(&s, st.get("checks").get(&id), st.get("last").get(&id), now).get("status").str_or("").to_string();
    let change = if before != "down" && after == "down" {
        Some("down")
    } else if before == "down" && after == "up" {
        Some("up")
    } else {
        None
    };
    let notify = match (change, s.get("notify").str_or("both")) {
        (Some("down"), "both" | "down") => true,
        (Some("up"), "both") => true,
        _ => false,
    };
    obj(vec![("state", st), ("change", change.map(Value::from).unwrap_or(Value::Null)), ("notify", notify.into())])
}

// ---------------------------------------------------------------- reports

fn esc(s: &str) -> String {
    s.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;").replace('"', "&quot;").replace('\'', "&#39;")
}

fn csv_field(s: &str) -> String {
    let mut t = s.replace('"', "\"\"");
    if t.starts_with(['=', '+', '-', '@']) {
        t.insert(0, '\'');
    }
    format!("\"{t}\"")
}

fn span(ms: i64) -> String {
    let m = (ms as f64 / 60000.0).round().max(1.0) as i64;
    if m < 60 {
        format!("{m} min")
    } else if m < 48 * 60 {
        if m % 60 == 0 {
            format!("{} h", m / 60)
        } else {
            format!("{} h {} min", m / 60, m % 60)
        }
    } else {
        format!("{} days", (m as f64 / 1440.0).round() as i64)
    }
}

/// {state, ids (none: all), range: 24h | 7d | 30d, format: html | csv | json, now, tzOffsetMin, generated, appVersion} -> {text, count}
pub fn report(v: &Value) -> Value {
    let st = v.get("state");
    let now = v.get("now").as_i64().unwrap_or(0);
    let tz = v.get("tzOffsetMin").as_i64().unwrap_or(0);
    let (window, range_title) = match v.get("range").str_or("7d") {
        "24h" => (DAY_MS, "the last 24 hours"),
        "30d" => (30 * DAY_MS, "the last 30 days"),
        _ => (7 * DAY_MS, "the last 7 days"),
    };
    let from = now - window;
    let ids: Vec<String> = v.get("ids").as_arr().iter().filter_map(|x| x.opt_str()).collect();
    let services: Vec<&Value> = st.get("services").as_arr().iter().filter(|s| ids.is_empty() || ids.iter().any(|i| Some(i.as_str()) == s.get("id").as_str())).collect();
    let in_range = |id: &str| -> Vec<Value> { st.get("checks").get(id).as_arr().iter().filter(|c| c.get("at").as_i64().unwrap_or(0) >= from).cloned().collect() };
    let text = match v.get("format").str_or("html") {
        "csv" => {
            let mut s = String::from("\u{feff}Service,Kind,Target,Time,Result,Response time (ms),Detail\r\n");
            for svc in &services {
                let id = svc.get("id").str_or("");
                for c in in_range(id) {
                    let f = [
                        svc.get("name").str_or("").to_string(),
                        kind_title(svc.get("kind").str_or("")).to_string(),
                        target(svc),
                        iso(c.get("at").as_i64().unwrap_or(0), tz),
                        if c.get("ok").truthy() { "Answered".to_string() } else { "No answer".to_string() },
                        c.get("ms").as_f64().map(|m| format!("{}", m.round())).unwrap_or_default(),
                        detail(svc, &c),
                    ];
                    s.push_str(&f.iter().map(|x| csv_field(x)).collect::<Vec<_>>().join(","));
                    s.push_str("\r\n");
                }
            }
            s
        }
        "json" => obj(vec![
            ("format", FORMAT.into()),
            ("formatVersion", 1u32.into()),
            ("appVersion", v.get("appVersion").clone()),
            ("exportedAt", now.into()),
            ("from", from.into()),
            ("services", Value::Arr(services.iter().map(|s| obj(vec![("service", (*s).clone()), ("checks", Value::Arr(in_range(s.get("id").str_or(""))))])).collect())),
        ])
        .to_json_pretty(),
        _ => {
            let mut s = String::new();
            let _ = write!(s, r#"<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Service Monitoring report</title><style>
body{{margin:0;padding:20px;background:#fff;color:#0b1220;font:17px/1.5 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}}h1{{font-size:26px;margin:0 0 4px}}h2{{font-size:20px;margin:24px 0 6px}}.muted{{color:#334155}}
table{{border-collapse:collapse;width:100%;font-size:15px}}th,td{{text-align:left;padding:6px 8px;border-bottom:1px solid #94a3b8;vertical-align:top}}th{{background:#e2e8f0}}.down{{color:#991b1b;font-weight:700}}.up{{color:#166534;font-weight:700}}
@media (prefers-color-scheme: dark){{body{{background:#0b1220;color:#f1f5f9}}.muted{{color:#cbd5e1}}th{{background:#1e293b}}th,td{{border-color:#475569}}.down{{color:#fca5a5}}.up{{color:#86efac}}}}</style></head><body>"#);
            let _ = write!(
                s,
                "<h1>Service Monitoring report</h1><p class=\"muted\">Generated {} by Network Administrator, for {}. {} service{}, all on the local network.</p>",
                esc(v.get("generated").str_or("")),
                range_title,
                services.len(),
                if services.len() == 1 { "" } else { "s" }
            );
            s.push_str("<table><tr><th>Service</th><th>Checks</th><th>Status now</th><th>Uptime</th><th>Average response</th><th>Outages</th></tr>");
            let mut outage_html = String::new();
            for svc in &services {
                let id = svc.get("id").str_or("");
                let all = stats(svc, st.get("checks").get(id), st.get("last").get(id), now);
                let list = Value::Arr(in_range(id));
                let l = checks_of(&list);
                let up = uptime(&l, now, window).map(|p| format!("{p}%")).unwrap_or_else(|| "No checks".into());
                let times: Vec<f64> = l.iter().filter(|c| c.ok).filter_map(|c| c.ms).collect();
                let avg = if times.is_empty() { "None".to_string() } else { format!("{} ms", (times.iter().sum::<f64>() / times.len() as f64).round()) };
                let outs: Vec<(i64, Option<i64>, String)> = outages(&checks_of(st.get("checks").get(id)), svc.get("downAfter").as_u32().unwrap_or(2).max(1) as usize).into_iter().filter(|o| o.1.map_or(true, |e| e >= from)).collect();
                let status = all.get("status").str_or("");
                let word = match status {
                    "up" => "Up",
                    "down" => "Down",
                    "paused" => "Paused",
                    _ => "Not checked yet",
                };
                let _ = write!(
                    s,
                    "<tr><td><strong>{}</strong><br><span class=\"muted\">{}</span></td><td>{}</td><td class=\"{}\">{}</td><td>{}</td><td>{}</td><td>{}</td></tr>",
                    esc(svc.get("name").str_or("")),
                    esc(&format!("{}, {}", kind_title(svc.get("kind").str_or("")), target(svc))),
                    l.len(),
                    status,
                    word,
                    esc(&up),
                    esc(&avg),
                    outs.len()
                );
                for (a, b, code) in outs.iter().rev() {
                    let reason = detail(svc, &obj(vec![("code", code.clone().into())]));
                    let _ = write!(
                        outage_html,
                        "<tr><td>{}</td><td>{}</td><td>{}</td><td>{}</td><td>{}</td></tr>",
                        esc(svc.get("name").str_or("")),
                        esc(&readable(*a, tz)),
                        b.map(|e| esc(&readable(e, tz))).unwrap_or_else(|| "Still down".into()),
                        b.map(|e| span(e - a)).unwrap_or_else(|| span(now - a)),
                        esc(&reason)
                    );
                }
            }
            s.push_str("</table>");
            if !outage_html.is_empty() {
                s.push_str("<h2>Outages</h2><p class=\"muted\">An outage starts at the first of the failed checks in a row that made the service Down, and ends at its next answer.</p><table><tr><th>Service</th><th>Start</th><th>End</th><th>How long</th><th>Reason</th></tr>");
                s.push_str(&outage_html);
                s.push_str("</table>");
            } else {
                s.push_str("<h2>Outages</h2><p>None in this period.</p>");
            }
            s.push_str("</body></html>\n");
            s
        }
    };
    obj(vec![("text", text.into()), ("count", services.len().into())])
}

pub fn call(op: &str, v: &Value) -> Option<Value> {
    Some(match op {
        "svc.validate" => validate(v),
        "svc.plan" => plan(v.get("service")),
        "svc.judge" => judge(v.get("expect"), v.get("result"), v.get("ms").as_f64().unwrap_or(0.0)),
        "svc.detail" => obj(vec![("text", detail(v.get("service"), v.get("check")).into())]),
        "svc.stats" => stats(v.get("service"), v.get("checks"), v.get("last"), v.get("now").as_i64().unwrap_or(0)),
        "svc.list" => list(v),
        "svc.record" => record(v),
        "svc.report" => report(v),
        "svc.limits" => obj(vec![("maxServices", MAX_SERVICES.into()), ("keepDays", 30u32.into())]),
        _ => return None,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::json::parse;

    fn svc(kind: &str, extra: &str) -> Value {
        parse(&format!(r#"{{"service":{{"id":"s1","name":"NAS web","kind":"{kind}","address":"192.168.1.31","port":5000,"path":"/","dnsName":"nas.lan","dnsType":"A","intervalMin":5,"timeoutS":5,"downAfter":2,"notify":"both"{extra}}}}}"#)).unwrap()
    }

    #[test]
    fn validate_local_only() {
        let ok = validate(&svc("http", ""));
        assert!(ok.get("ok").truthy(), "{}", ok.to_json());
        let bad = validate(&parse(r#"{"service":{"name":"x","kind":"http","address":"8.8.8.8","port":80}}"#).unwrap());
        assert!(!bad.get("ok").truthy());
        assert!(bad.get("errors").get("address").str_or("").contains("public address"));
        let bad = validate(&parse(r#"{"service":{"name":"","kind":"tcp","address":"192.168.1","port":70000}}"#).unwrap());
        let e = bad.get("errors");
        assert!(!e.get("name").is_null() && !e.get("address").is_null() && !e.get("port").is_null());
        let dns = validate(&parse(r#"{"service":{"name":"d","kind":"dns","address":"192.168.1.1","dnsName":"bad name"}}"#).unwrap());
        assert!(!dns.get("errors").get("dnsName").is_null());
        let path = validate(&parse(r#"{"service":{"name":"p","kind":"http","address":"192.168.1.1","port":80,"path":"/a b"}}"#).unwrap());
        assert!(!path.get("errors").get("path").is_null());
        let odd = validate(&parse(r#"{"service":{"name":"o","kind":"tcp","address":"10.0.0.2","port":"22","intervalMin":7,"timeoutS":99,"downAfter":9,"notify":"loud"}}"#).unwrap());
        let s = odd.get("service");
        assert_eq!((s.get("intervalMin").as_u32(), s.get("timeoutS").as_u32(), s.get("downAfter").as_u32(), s.get("notify").as_str()), (Some(5), Some(5), Some(2), Some("both")));
        assert_eq!(s.get("port").as_u32(), Some(22));
    }

    #[test]
    fn plans() {
        let s = validate(&svc("http", "")).get("service").clone();
        let p = plan(&s);
        let a = p.get("action");
        assert_eq!(a.get("kind").as_str(), Some("svc"));
        assert_eq!(a.get("proto").as_str(), Some("http"));
        let req = String::from_utf8(wire::b64_decode(a.get("send").str_or("")).unwrap()).unwrap();
        assert!(req.starts_with("GET / HTTP/1.1\r\nHost: 192.168.1.31:5000\r\n"), "{req}");
        assert!(req.ends_with("\r\n\r\n"));
        let s = validate(&svc("https", r#","port":443"#)).get("service").clone();
        let a = plan(&s).get("action").clone();
        assert!(a.get("tls").truthy());
        assert!(String::from_utf8(wire::b64_decode(a.get("send").str_or("")).unwrap()).unwrap().contains("Host: 192.168.1.31\r\n"));
        let s = validate(&svc("ssh", r#","port":22"#)).get("service").clone();
        let p = plan(&s);
        assert_eq!(p.get("action").get("proto").as_str(), Some("banner"));
        assert!(p.get("action").get("send").is_null());
        let s = validate(&svc("dns", "")).get("service").clone();
        let p = plan(&s);
        assert_eq!(p.get("action").get("kind").as_str(), Some("udp"));
        assert_eq!(p.get("action").get("sends").as_arr()[0].get("port").as_u32(), Some(53));
        let s = validate(&svc("tcp", "")).get("service").clone();
        assert_eq!(plan(&s).get("expect").get("type").as_str(), Some("connect"));
    }

    fn b64(s: &[u8]) -> String {
        wire::b64_encode(s)
    }

    #[test]
    fn judges() {
        let http = obj(vec![("type", "http".into()), ("below", 500u32.into())]);
        let r = parse(&format!(r#"{{"ok":true,"rttMs":3,"firstMs":21.44,"data":"{}"}}"#, b64(b"HTTP/1.1 200 OK\r\nServer: x\r\n\r\n"))).unwrap();
        let c = judge(&http, &r, 50.0);
        assert!(c.get("ok").truthy());
        assert_eq!(c.get("ms").as_f64(), Some(21.4));
        assert_eq!(c.get("n").as_u32(), Some(200));
        let s = validate(&svc("http", "")).get("service").clone();
        assert_eq!(detail(&s, &c), "200 OK");
        let r = parse(&format!(r#"{{"ok":true,"rttMs":3,"firstMs":9,"data":"{}"}}"#, b64(b"HTTP/1.0 401 Unauthorized\r\n"))).unwrap();
        assert!(judge(&http, &r, 0.0).get("ok").truthy(), "a login page is still up");
        let r = parse(&format!(r#"{{"ok":true,"rttMs":3,"firstMs":9,"data":"{}"}}"#, b64(b"HTTP/1.1 503 Service Unavailable\r\n"))).unwrap();
        let c = judge(&http, &r, 0.0);
        assert_eq!((c.get("ok").truthy(), c.get("code").as_str()), (false, Some("http-error")));
        assert_eq!(detail(&s, &c), "Server error: 503 Service Unavailable");
        let r = parse(&format!(r#"{{"ok":true,"data":"{}"}}"#, b64(b"SSH-2.0-OpenSSH_9.2\r\n"))).unwrap();
        assert_eq!(judge(&http, &r, 7.0).get("code").as_str(), Some("unexpected"));
        let r = parse(r#"{"ok":true,"rttMs":2,"data":""}"#).unwrap();
        assert_eq!(judge(&http, &r, 7.0).get("code").as_str(), Some("closed"));
        for (e, code) in [("timeout", "timeout"), ("Connection refused", "refused"), ("EHOSTUNREACH", "unreachable"), ("refused: target is not a private address", "refused"), ("weird", "error")] {
            let r = parse(&format!(r#"{{"ok":false,"error":"{e}"}}"#)).unwrap();
            assert_eq!(judge(&http, &r, 0.0).get("code").as_str(), Some(code), "{e}");
        }
        let ssh = obj(vec![("type", "prefix".into()), ("prefix", "SSH-".into())]);
        let r = parse(&format!(r#"{{"ok":true,"rttMs":2,"firstMs":11,"data":"{}"}}"#, b64(b"SSH-2.0-OpenSSH_9.2p1 Debian-2\r\n"))).unwrap();
        let c = judge(&ssh, &r, 0.0);
        assert!(c.get("ok").truthy());
        let ss = validate(&svc("ssh", r#","port":22"#)).get("service").clone();
        assert_eq!(detail(&ss, &c), "SSH-2.0-OpenSSH_9.2p1 Debian-2");
        let tcp = obj(vec![("type", "connect".into())]);
        let c = judge(&tcp, &parse(r#"{"ok":true,"rttMs":4.04}"#).unwrap(), 9.0);
        assert_eq!((c.get("ok").truthy(), c.get("ms").as_f64()), (true, Some(4.0)));
    }

    fn dns_answer(id: u16, rcode: u8, with_a: bool) -> Vec<u8> {
        let mut m = wire::query(id, "nas.lan", wire::TYPE_A, false, true).unwrap();
        m[2] |= 0x80;
        m[3] = (m[3] & 0xf0) | rcode;
        if with_a {
            m[7] = 1;
            m.extend_from_slice(&[0xc0, 0x0c, 0, 1, 0, 1, 0, 0, 0, 60, 0, 4, 192, 168, 1, 31]);
        }
        m
    }

    #[test]
    fn judges_dns() {
        let s = validate(&svc("dns", r#","address":"192.168.1.1""#)).get("service").clone();
        let ex = plan(&s).get("expect").clone();
        let r = |m: &[u8], ip: &str| parse(&format!(r#"{{"ok":true,"packets":[{{"ip":"{ip}","port":53,"data":"{}"}}]}}"#, b64(m))).unwrap();
        let c = judge(&ex, &r(&dns_answer(DNS_ID, 0, true), "192.168.1.1"), 6.0);
        assert!(c.get("ok").truthy());
        assert_eq!(detail(&s, &c), "nas.lan is 192.168.1.31");
        assert_eq!(judge(&ex, &r(&dns_answer(DNS_ID, 3, false), "192.168.1.1"), 6.0).get("code").as_str(), Some("no-name"));
        assert_eq!(judge(&ex, &r(&dns_answer(DNS_ID, 2, false), "192.168.1.1"), 6.0).get("code").as_str(), Some("dns-error"));
        assert_eq!(judge(&ex, &r(&dns_answer(1, 0, true), "192.168.1.1"), 6.0).get("code").as_str(), Some("timeout"), "other id");
        assert_eq!(judge(&ex, &r(&dns_answer(DNS_ID, 0, true), "192.168.1.9"), 6.0).get("code").as_str(), Some("timeout"), "other server");
        assert_eq!(judge(&ex, &parse(r#"{"ok":true,"packets":[]}"#).unwrap(), 6.0).get("code").as_str(), Some("timeout"));
    }

    const M: i64 = 60_000;

    fn state(checks: &[(i64, bool)], down_after: u32) -> Value {
        let list: Vec<String> = checks.iter().map(|(at, ok)| format!(r#"{{"at":{at},"ok":{ok},"ms":{},"code":"{}"}}"#, if *ok { "10" } else { "null" }, if *ok { "answered" } else { "timeout" })).collect();
        parse(&format!(
            r#"{{"services":[{{"id":"s1","name":"NAS web","kind":"http","address":"192.168.1.31","port":5000,"path":"/","intervalMin":5,"timeoutS":5,"downAfter":{down_after},"notify":"both"}}],"checks":{{"s1":[{}]}},"last":{{}}}}"#,
            list.join(",")
        ))
        .unwrap()
    }

    #[test]
    fn status_and_outages() {
        let now = 100 * DAY_MS;
        let st = state(&[(now - 30 * M, true), (now - 25 * M, false), (now - 20 * M, true), (now - 15 * M, false), (now - 10 * M, false), (now - 5 * M, false)], 2);
        let s = &st.get("services").as_arr()[0];
        let x = stats(s, st.get("checks").get("s1"), &Value::Null, now);
        assert_eq!(x.get("status").as_str(), Some("down"));
        assert_eq!(x.get("since").as_i64(), Some(now - 15 * M), "starts at the first of the failed checks in a row");
        assert_eq!(x.get("outages").as_arr().len(), 1, "one lone failure is no outage");
        assert_eq!(x.get("up24").as_f64(), Some(33.3));
        assert_eq!(x.get("outages").as_arr()[0].get("reason").as_str(), Some("Timed out after 5 s"));
        let st = state(&[(now - 20 * M, false), (now - 15 * M, false), (now - 10 * M, true)], 2);
        let x = stats(&st.get("services").as_arr()[0], st.get("checks").get("s1"), &Value::Null, now);
        assert_eq!(x.get("status").as_str(), Some("up"));
        assert_eq!(x.get("since").as_i64(), Some(now - 10 * M));
        assert_eq!(x.get("outages").as_arr()[0].get("end").as_i64(), Some(now - 10 * M));
        let st = state(&[], 2);
        assert_eq!(stats(&st.get("services").as_arr()[0], &Value::Null, &Value::Null, now).get("status").as_str(), Some("waiting"));
    }

    #[test]
    fn record_changes_and_trims() {
        let now = 100 * DAY_MS;
        let st = state(&[(now - 31 * DAY_MS, true), (now - 10 * M, true), (now - 5 * M, false)], 2);
        let r = record(&obj(vec![("state", st), ("id", "s1".into()), ("now", now.into()), ("check", parse(&format!(r#"{{"at":{now},"ok":false,"ms":null,"code":"timeout"}}"#)).unwrap())]));
        assert_eq!(r.get("change").as_str(), Some("down"));
        assert!(r.get("notify").truthy());
        let st = r.get("state").clone();
        assert_eq!(st.get("checks").get("s1").as_arr().len(), 3, "the 31-day-old check is dropped");
        let r = record(&obj(vec![("state", st), ("id", "s1".into()), ("now", (now + 5 * M).into()), ("check", parse(&format!(r#"{{"at":{},"ok":true,"ms":9,"code":"answered"}}"#, now + 5 * M)).unwrap())]));
        assert_eq!(r.get("change").as_str(), Some("up"));
        let mut st = r.get("state").clone();
        st.get_mut("services").map(|s| if let Value::Arr(a) = s { a[0].set("notify", "down".into()) });
        let r = record(&obj(vec![("state", st.clone()), ("id", "s1".into()), ("now", (now + 10 * M).into()), ("check", parse(&format!(r#"{{"at":{},"ok":true,"ms":9,"code":"answered"}}"#, now + 10 * M)).unwrap())]));
        assert!(r.get("change").is_null());
    }

    #[test]
    fn list_sorts_and_filters() {
        let now = 100 * DAY_MS;
        let st = parse(&format!(
            r#"{{"services":[{{"id":"a","name":"Beta","kind":"tcp","address":"10.0.0.1","port":1,"downAfter":1}},{{"id":"b","name":"alpha","kind":"tcp","address":"10.0.0.2","port":1,"downAfter":1}},{{"id":"c","name":"Gamma","kind":"tcp","address":"10.0.0.3","port":1,"downAfter":1,"paused":true}}],
            "checks":{{"a":[{{"at":{t},"ok":true,"ms":30,"code":"answered"}}],"b":[{{"at":{t},"ok":false,"code":"refused"}}]}}}}"#,
            t = now - M
        ))
        .unwrap();
        let l = list(&obj(vec![("state", st.clone()), ("now", now.into())]));
        let names: Vec<&str> = l.get("items").as_arr().iter().map(|i| i.get("service").get("name").str_or("")).collect();
        assert_eq!(names, ["alpha", "Beta", "Gamma"], "down first, paused last");
        assert_eq!(l.get("counts").get("down").as_u32(), Some(1));
        let l = list(&obj(vec![("state", st.clone()), ("now", now.into()), ("filter", "up".into())]));
        assert_eq!(l.get("items").as_arr().len(), 1);
        let l = list(&obj(vec![("state", st), ("now", now.into()), ("sort", "name".into())]));
        assert_eq!(l.get("items").as_arr()[0].get("service").get("name").as_str(), Some("alpha"));
    }

    #[test]
    fn reports() {
        let now = 100 * DAY_MS;
        let st = state(&[(now - 20 * M, true), (now - 15 * M, false), (now - 10 * M, false), (now - 5 * M, true)], 2);
        for f in ["html", "csv", "json"] {
            let r = report(&obj(vec![("state", st.clone()), ("now", now.into()), ("format", f.into()), ("range", "24h".into()), ("generated", "today".into())]));
            let t = r.get("text").str_or("");
            match f {
                "html" => {
                    assert!(t.contains("Service Monitoring report") && t.contains("NAS web") && t.contains("<h2>Outages</h2>") && t.contains("10 min"), "{t}");
                    assert!(t.contains("50%"));
                }
                "csv" => assert_eq!(t.lines().count(), 5, "{t}"),
                _ => assert!(parse(t).unwrap().get("services").as_arr()[0].get("checks").as_arr().len() == 4),
            }
        }
    }

    /// Writes tests/fixtures/svc-judge.json: answers and this code's verdicts,
    /// which the Kotlin copy of the rules (MonitorStore.judge) must match.
    #[test]
    fn judge_fixtures_match_the_file() {
        let http = obj(vec![("type", "http".into()), ("below", 500u32.into())]);
        let ssh = obj(vec![("type", "prefix".into()), ("prefix", "SSH-".into())]);
        let tcp = obj(vec![("type", "connect".into())]);
        let dns = obj(vec![("type", "dns".into()), ("id", (DNS_ID as u32).into()), ("server", "192.168.1.1".into())]);
        let r = |s: &str| parse(s).unwrap();
        let pk = |m: &[u8], ip: &str| r(&format!(r#"{{"ok":true,"packets":[{{"ip":"{ip}","port":53,"data":"{}"}}]}}"#, b64(m)));
        let cases: Vec<(Value, Value)> = vec![
            (http.clone(), r(&format!(r#"{{"ok":true,"rttMs":3,"firstMs":21.44,"data":"{}"}}"#, b64(b"HTTP/1.1 200 OK\r\n\r\n")))),
            (http.clone(), r(&format!(r#"{{"ok":true,"rttMs":3,"firstMs":9,"data":"{}"}}"#, b64(b"HTTP/1.0 401 Unauthorized\r\n")))),
            (http.clone(), r(&format!(r#"{{"ok":true,"rttMs":3,"firstMs":9,"data":"{}"}}"#, b64(b"HTTP/1.1 503 Busy\r\n")))),
            (http.clone(), r(&format!(r#"{{"ok":true,"rttMs":3,"data":"{}"}}"#, b64(b"SSH-2.0-x\r\n")))),
            (http.clone(), r(r#"{"ok":true,"rttMs":2,"data":""}"#)),
            (http.clone(), r(r#"{"ok":false,"error":"timeout"}"#)),
            (http.clone(), r(r#"{"ok":false,"error":"Connection refused"}"#)),
            (http.clone(), r(r#"{"ok":false,"error":"connect failed: EHOSTUNREACH (No route to host)"}"#)),
            (http.clone(), r(r#"{"ok":false,"error":"handshake failed"}"#)),
            (ssh.clone(), r(&format!(r#"{{"ok":true,"rttMs":2,"firstMs":11,"data":"{}"}}"#, b64(b"SSH-2.0-OpenSSH_9.2\r\n")))),
            (ssh.clone(), r(&format!(r#"{{"ok":true,"rttMs":2,"firstMs":11,"data":"{}"}}"#, b64(b"220 FTP ready\r\n")))),
            (ssh.clone(), r(r#"{"ok":true,"rttMs":2}"#)),
            (tcp.clone(), r(r#"{"ok":true,"rttMs":4.04}"#)),
            (tcp.clone(), r(r#"{"ok":false,"error":"timeout"}"#)),
            (dns.clone(), pk(&dns_answer(DNS_ID, 0, true), "192.168.1.1")),
            (dns.clone(), pk(&dns_answer(DNS_ID, 3, false), "192.168.1.1")),
            (dns.clone(), pk(&dns_answer(DNS_ID, 0, false), "192.168.1.1")),
            (dns.clone(), pk(&dns_answer(DNS_ID, 2, false), "192.168.1.1")),
            (dns.clone(), pk(&dns_answer(7, 0, true), "192.168.1.1")),
            (dns.clone(), pk(&dns_answer(DNS_ID, 0, true), "192.168.1.2")),
            (dns.clone(), r(r#"{"ok":false,"error":"refused: UDP port not allowed"}"#)),
        ];
        let out: Vec<Value> = cases
            .into_iter()
            .map(|(e, res)| {
                let mut verdict = judge(&e, &res, 7.0);
                verdict.set("data", Value::Null);
                verdict.set("error", Value::Null);
                obj(vec![("expect", e), ("result", res), ("wallMs", 7u32.into()), ("verdict", verdict)])
            })
            .collect();
        let text = Value::Arr(out).to_json_pretty() + "\n";
        let path = concat!(env!("CARGO_MANIFEST_DIR"), "/../tests/fixtures/svc-judge.json");
        if std::env::var("UPDATE_FIXTURES").is_ok() {
            std::fs::write(path, &text).unwrap();
        }
        let saved = std::fs::read_to_string(path).unwrap_or_default();
        assert_eq!(saved, text, "tests/fixtures/svc-judge.json is out of date: run UPDATE_FIXTURES=1 cargo test");
    }
}
