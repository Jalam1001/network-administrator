//! Network Diagnostics (module 4, v0.7.0): plans each test as host actions
//! and reads the answers into a result. Local first, as Javed chose on
//! 29 December 2026: Ping, Port check and Traceroute go only to private,
//! link-local or loopback addresses. On 30 December, after his phone showed
//! "Not checked" (its DNS servers 9.9.9.9 and 1.1.1.1 are on the internet),
//! he asked for the checks that strictly local had to skip ("We need to add
//! those checks that fail since it's only local"). So the Quick check, unless
//! its internet checks are turned off, asks the DNS servers this device is set
//! to use wherever they are, then makes one TCP connection to port 443 of the
//! address they gave for the probe name (nothing is sent over it), and DNS
//! lookup may ask the device's own DNS servers. The screen says so.
//!
//! Tests: quick (network, gateway, local DNS server, a name through it),
//! ping (ICMP echo where the platform allows, with loss and times), port
//! (TCP connect), dns (name or reverse lookup through a local DNS server),
//! trace (traceroute, only through the local agent on a computer) and speed
//! (download from a paired phone server or the agent; the page measures it,
//! the core works out the result).

use std::fmt::Write;

use crate::ipv4;
use crate::json::{obj, parse, strs, Value};
use crate::wire;

pub const TESTS: [&str; 6] = ["quick", "ping", "port", "dns", "trace", "speed"];
pub const MAX_PINGS: u32 = 50;
pub const MAX_PORTS: usize = 20;
/// The name the quick check asks the local DNS server for (reserved by IANA for examples).
pub const PROBE_NAME: &str = "example.com";
pub const FORMAT: &str = "network-administrator-diagnostics";

fn title_of(test: &str) -> &'static str {
    match test {
        "quick" => "Quick check",
        "ping" => "Ping",
        "port" => "Port check",
        "dns" => "DNS lookup",
        "trace" => "Traceroute",
        "speed" => "Local speed",
        _ => "Test",
    }
}

fn reject(msg: &str) -> Value {
    obj(vec![("ok", false.into()), ("message", msg.into())])
}

/// DNS servers of the network that are on a local address; the others are skipped (strictly local).
fn local_dns(net: &Value) -> (Vec<String>, Vec<String>) {
    let mut local = Vec::new();
    let mut other = Vec::new();
    for d in net.get("dns").as_arr().iter().filter_map(|d| d.opt_str()) {
        match ipv4::parse_ipv4(&d) {
            Some(a) if ipv4::is_local(a) => local.push(d),
            _ => other.push(d),
        }
    }
    (local, other)
}

fn host_kind(host: &Value) -> &str {
    host.get("kind").str_or("browser")
}

/// Which tests this host can run, and why not where it cannot.
pub fn tests(host: &Value, net: &Value) -> Value {
    let kind = host_kind(host);
    let can_scan = kind == "android" || kind == "agent";
    let node_agent = kind == "agent" && host.get("server").as_str() != Some("android");
    let lan = host.get("lan").truthy();
    let (dns_local, dns_other) = local_dns(net);
    let mut out = Vec::new();
    for t in TESTS {
        let why: Option<String> = if !can_scan {
            Some("This page cannot send network probes here. Use the Android app, or start the local server (see Discovery).".into())
        } else {
            match t {
                "trace" if !node_agent => Some("Traceroute needs the local agent on a computer: Android does not let apps set the hop limit without root.".into()),
                "speed" if !lan => Some("Local speed needs two devices: open the web app on another device and pair it with this phone's server (Discovery, Use a phone's server), then run it there.".into()),
                _ => None,
            }
        };
        out.push(obj(vec![
            ("id", t.into()),
            ("title", title_of(t).into()),
            ("available", why.is_none().into()),
            ("why", why.into()),
        ]));
    }
    obj(vec![
        ("tests", Value::Arr(out)),
        ("localDns", strs(&dns_local)),
        ("otherDns", strs(&dns_other)),
        ("gateway", net.get("gateway").clone()),
    ])
}

fn reach(id: u32, ip: &str, steps: Vec<Value>, label: &str, gap_ms: u32) -> Value {
    obj(vec![
        ("id", id.into()),
        ("kind", "reach".into()),
        ("ip", ip.into()),
        ("steps", Value::Arr(steps)),
        ("label", label.into()),
        ("gapMs", gap_ms.into()),
    ])
}

fn icmp(timeout: u32) -> Value {
    obj(vec![("icmp", true.into()), ("timeoutMs", timeout.into())])
}

fn tcp(port: u32, timeout: u32) -> Value {
    obj(vec![("tcp", port.into()), ("timeoutMs", timeout.into())])
}

fn dns_action(id: u32, server: &str, name: &str, qtype: u16, label: &str) -> Option<Value> {
    let q = wire::query((id & 0xffff) as u16, name, qtype, false, true)?;
    Some(obj(vec![
        ("id", id.into()),
        ("kind", "udp".into()),
        ("purpose", "diagnostics DNS".into()),
        ("multicast", false.into()),
        ("listenMs", 2500u32.into()),
        ("sends", Value::Arr(vec![obj(vec![("ip", server.into()), ("port", 53u32.into()), ("data", wire::b64_encode(&q).into())])])),
        ("label", label.into()),
        ("gapMs", 0u32.into()),
        ("dnsName", name.into()),
        ("dnsServer", server.into()),
        ("qtype", (qtype as u32).into()),
    ]))
}

fn local_target(s: &str) -> Result<String, &'static str> {
    let t = s.trim();
    match ipv4::parse_ipv4(t) {
        Some(a) if ipv4::is_local(a) => Ok(ipv4::format(a)),
        Some(_) => Err("Ping, Port check and Traceroute test devices on your network only (strictly local): private (10.x, 172.16 to 31.x, 192.168.x), link-local (169.254.x) and loopback (127.x) addresses."),
        None => Err("Type an IPv4 address, for example 192.168.1.1."),
    }
}

fn ports_of(text: &str) -> Result<Vec<u32>, &'static str> {
    let mut out = Vec::new();
    for p in text.split([',', ' ']).filter(|p| !p.is_empty()) {
        let n: u32 = p.parse().map_err(|_| "Ports are numbers from 1 to 65535, separated by commas.")?;
        if !(1..=65535).contains(&n) {
            return Err("Ports are numbers from 1 to 65535, separated by commas.");
        }
        if !out.contains(&n) {
            out.push(n);
        }
    }
    if out.is_empty() {
        return Err("Type at least one port, for example 22, 80, 443.");
    }
    if out.len() > MAX_PORTS {
        return Err("At most 20 ports at a time.");
    }
    Ok(out)
}

fn valid_name(n: &str) -> bool {
    !n.is_empty() && n.len() <= 253 && n.split('.').all(|l| !l.is_empty() && l.len() <= 63 && l.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_'))
}

/// The actions for one test. The page runs them one after another, waiting `gapMs` after each.
pub fn plan(v: &Value) -> Value {
    let test = v.get("test").str_or("");
    let net = v.get("network");
    let host = v.get("host");
    let o = v.get("options");
    let avail = tests(host, net);
    let Some(t) = avail.get("tests").as_arr().iter().find(|x| x.get("id").as_str() == Some(test)) else {
        return reject("Unknown test.");
    };
    if !t.get("available").truthy() {
        return reject(t.get("why").str_or("This test is not available here."));
    }
    let (dns_local, dns_other) = local_dns(net);
    let mut actions: Vec<Value> = Vec::new();
    let mut id = v.get("firstId").as_u32().unwrap_or(1);
    // Quick check: also the internet (a DNS server on the internet, then one connection to port 443). On unless turned off.
    let internet = test == "quick" && !matches!(o.get("internet"), Value::Bool(false));
    let mut next = || {
        id += 1;
        id - 1
    };
    let target: String;
    match test {
        "quick" => {
            target = net.get("label").str_or("this device's network").to_string();
            if let Some(gw) = net.get("gateway").as_str().filter(|g| ipv4::parse_ipv4(g).map(ipv4::is_local).unwrap_or(false)) {
                for i in 0..3 {
                    actions.push(reach(next(), gw, vec![icmp(1000), tcp(80, 600), tcp(443, 600), tcp(53, 600)], &format!("gateway {i}"), 300));
                }
            }
            // Internet checks on (the default, Javed 30 Dec): the DNS servers this device is set to use,
            // wherever they are; off: only those on local addresses (strictly local).
            let servers: Vec<&String> = if internet { dns_local.iter().chain(dns_other.iter()).collect() } else { dns_local.iter().collect() };
            for s in servers.into_iter().take(2) {
                if let Some(a) = dns_action(next(), s, PROBE_NAME, wire::TYPE_A, "dns") {
                    actions.push(a);
                }
            }
        }
        "ping" => {
            target = match local_target(o.get("target").str_or("")) {
                Ok(t) => t,
                Err(m) => return reject(m),
            };
            let count = o.get("count").as_u32().unwrap_or(10).clamp(1, MAX_PINGS);
            for i in 0..count {
                actions.push(reach(next(), &target, vec![icmp(1000)], &format!("ping {}", i + 1), if i + 1 == count { 0 } else { 1000 }));
            }
        }
        "port" => {
            target = match local_target(o.get("target").str_or("")) {
                Ok(t) => t,
                Err(m) => return reject(m),
            };
            let ports = match ports_of(o.get("ports").str_or("")) {
                Ok(p) => p,
                Err(m) => return reject(m),
            };
            for p in ports {
                actions.push(reach(next(), &target, vec![tcp(p, 2000)], &format!("port {p}"), 0));
            }
        }
        "dns" => {
            let name = o.get("name").str_or("").trim().trim_end_matches('.').to_ascii_lowercase();
            let server = match o.get("server").as_str().map(str::trim).filter(|s| !s.is_empty()) {
                // A DNS server this device is set to use may be on the internet; any other must be on the local network.
                Some(s) if dns_other.iter().any(|d| d == s) => s.to_string(),
                Some(s) => match local_target(s) {
                    Ok(t) => t,
                    Err(_) => return reject("Pick one of the DNS servers this device is set to use, or type a DNS server on your network, such as your router."),
                },
                None => match dns_local.first().or(dns_other.first()) {
                    Some(s) => s.clone(),
                    None => return reject("This network reports no DNS server. Type the address of a DNS server on your network, such as your router."),
                },
            };
            let (qname, qtype) = match ipv4::parse_ipv4(&name) {
                Some(a) => (wire::reverse_name(a), wire::TYPE_PTR),
                None if valid_name(&name) => (name.clone(), wire::TYPE_A),
                None => return reject("Type a name such as printer.lan or example.com, or an IPv4 address for a reverse lookup."),
            };
            target = name;
            match dns_action(next(), &server, &qname, qtype, "dns") {
                Some(a) => actions.push(a),
                None => return reject("That name is too long."),
            }
        }
        "trace" => {
            target = match local_target(o.get("target").str_or("")) {
                Ok(t) => t,
                Err(m) => return reject(m),
            };
            actions.push(obj(vec![
                ("id", next().into()),
                ("kind", "trace".into()),
                ("ip", target.clone().into()),
                ("maxHops", 15u32.into()),
                ("timeoutMs", 1000u32.into()),
                ("label", "trace".into()),
                ("gapMs", 0u32.into()),
            ]));
        }
        "speed" => {
            // Measured by the page (a download from the server it is connected to); no host action.
            target = v.get("server").str_or("the connected server").to_string();
            let mb = o.get("megabytes").as_u32().unwrap_or(10).clamp(1, 100);
            return obj(vec![("ok", true.into()), ("test", test.into()), ("title", title_of(test).into()), ("target", target.into()), ("actions", Value::Arr(vec![])), ("speedBytes", (mb * 1_000_000).into())]);
        }
        _ => return reject("Unknown test."),
    }
    obj(vec![
        ("ok", true.into()),
        ("test", test.into()),
        ("title", title_of(test).into()),
        ("target", target.into()),
        ("actions", Value::Arr(actions)),
        ("nextId", id.into()),
        ("internet", internet.into()),
    ])
}

/// Is this address on the internet (public unicast, not local, not CGNAT, not multicast)?
fn is_public(ip: &str) -> bool {
    match ipv4::parse_ipv4(ip) {
        Some(a) => !ipv4::is_local(a) && (a >> 24) != 0 && (a >> 24) < 224 && (a >> 22) != 0x191,
        None => false,
    }
}

/// Actions that depend on earlier answers. Quick check with internet checks on: once a DNS server
/// has given an address for the probe name, one TCP connection to port 443 there (nothing is sent).
pub fn next(v: &Value) -> Value {
    let p = v.get("plan");
    let results = v.get("results").as_arr();
    let mut out = Vec::new();
    let id = p.get("nextId").as_u32().unwrap_or(1);
    let done = p.get("actions").as_arr().iter().any(|a| a.get("label").as_str() == Some("internet"));
    if p.get("test").as_str() == Some("quick") && p.get("internet").truthy() && !done {
        let addr = p.get("actions").as_arr().iter().filter(|a| a.get("kind").as_str() == Some("udp")).find_map(|a| {
            dns_answer(a, result_for(results, a.get("id").as_u32().unwrap_or(0))).0.and_then(|l| l.into_iter().find(|x| is_public(x)))
        });
        if let Some(ip) = addr {
            let mut a = reach(id, &ip, vec![tcp(443, 3000)], "internet", 0);
            if let Value::Obj(ref mut m) = a {
                m.push(("purpose".into(), "internet".into()));
            }
            out.push(a);
        }
    }
    let n = out.len() as u32;
    obj(vec![("actions", Value::Arr(out)), ("nextId", (id + n).into())])
}

// ----------------------------------------------------------------- results

fn result_for<'a>(results: &'a [Value], id: u32) -> Option<&'a Value> {
    results.iter().find(|r| r.get("id").as_u32() == Some(id))
}

fn line(label: &str, value: String, tone: &str, note: Option<String>, tag: &str) -> Value {
    obj(vec![("label", label.into()), ("value", value.into()), ("tone", tone.into()), ("note", note.into()), ("tag", tag.into())])
}

fn ms(v: f64) -> String {
    if v < 10.0 {
        format!("{:.1} ms", v)
    } else {
        format!("{:.0} ms", v)
    }
}

/// Times of the answered probes, in order, and how many were sent.
fn rtts(actions: &[Value], results: &[Value]) -> (Vec<Option<f64>>, usize) {
    let mut out = Vec::new();
    for a in actions {
        let id = a.get("id").as_u32().unwrap_or(0);
        // A probe that never ran (the test was stopped first) is not counted as sent or lost.
        match result_for(results, id) {
            None => continue,
            Some(r) if !r.get("ok").truthy() && r.get("error").as_str() == Some("stopped") => continue,
            Some(r) => out.push(if r.get("ok").truthy() { Some(r.get("rttMs").as_f64().unwrap_or(0.0)) } else { None }),
        }
    }
    let n = out.len();
    (out, n)
}

pub struct Stats {
    pub sent: usize,
    pub received: usize,
    pub loss: f64,
    pub min: f64,
    pub avg: f64,
    pub max: f64,
    pub jitter: f64,
}

pub fn stats(samples: &[Option<f64>]) -> Stats {
    let got: Vec<f64> = samples.iter().filter_map(|x| *x).collect();
    let sent = samples.len();
    let received = got.len();
    let loss = if sent == 0 { 0.0 } else { (sent - received) as f64 * 100.0 / sent as f64 };
    let (min, max) = got.iter().fold((f64::MAX, 0.0f64), |(a, b), x| (a.min(*x), b.max(*x)));
    let avg = if received == 0 { 0.0 } else { got.iter().sum::<f64>() / received as f64 };
    // Jitter: the mean difference between consecutive answers (RFC 3550 style, without smoothing).
    let jitter = if received < 2 { 0.0 } else { got.windows(2).map(|w| (w[1] - w[0]).abs()).sum::<f64>() / (received - 1) as f64 };
    Stats { sent, received, loss, min: if received == 0 { 0.0 } else { min }, avg, max, jitter }
}

fn dns_answer(a: &Value, r: Option<&Value>) -> (Option<Vec<String>>, Option<f64>, String) {
    let Some(r) = r else { return (None, None, "no result".into()) };
    if !r.get("ok").truthy() {
        return (None, None, r.get("error").str_or("not sent").to_string());
    }
    let server = a.get("dnsServer").str_or("");
    let qtype = a.get("qtype").as_u32().unwrap_or(1) as u16;
    for p in r.get("packets").as_arr() {
        if p.get("ip").as_str() != Some(server) {
            continue;
        }
        let Some(m) = p.get("data").as_str().and_then(wire::b64_decode) else { continue };
        if !wire::is_response(&m) || wire::id(&m) != Some((a.get("id").as_u32().unwrap_or(0) & 0xffff) as u16) {
            continue;
        }
        let rc = wire::rcode(&m).unwrap_or(2);
        let answers: Vec<String> = wire::parse(&m).into_iter().filter(|x| x.rtype == qtype).filter_map(|x| x.data).collect();
        let t = p.get("rttMs").as_f64();
        return match rc {
            0 => (Some(answers), t, "answered".into()),
            3 => (Some(Vec::new()), t, "no such name".into()),
            2 => (None, t, "server failure".into()),
            5 => (None, t, "refused".into()),
            n => (None, t, format!("error code {n}")),
        };
    }
    (None, None, "no answer".into())
}

/// Read the answers of a finished test into a result the screen and the history keep.
pub fn result(v: &Value) -> Value {
    let p = v.get("plan");
    let test = p.get("test").str_or("");
    let actions = p.get("actions").as_arr();
    let results = v.get("results").as_arr();
    let net = v.get("network");
    let cancelled = v.get("cancelled").truthy();
    let mut lines: Vec<Value> = Vec::new();
    let mut samples: Vec<Value> = Vec::new();
    let mut verdict = "pass";
    let mut scope = "local";
    let mut summary = String::new();
    let mut stats_v = Value::Null;
    match test {
        "quick" => {
            let has_ip = net.get("ipv4").as_str().is_some();
            lines.push(line(
                "This device's network",
                if has_ip { format!("{} with address {}", net.get("label").str_or("Network"), net.get("ipv4").str_or("")) } else { "No IPv4 address".into() },
                if has_ip { "good" } else { "bad" },
                None,
                "verified",
            ));
            if !has_ip {
                verdict = "fail";
            }
            let gw_actions: Vec<Value> = actions.iter().filter(|a| a.get("label").str_or("").starts_with("gateway")).cloned().collect();
            if gw_actions.is_empty() {
                lines.push(line("Gateway", "None reported for this network".into(), "warn", Some("Without a gateway, devices here cannot reach other networks.".into()), "unavailable"));
                verdict = "fail";
            } else {
                let (s, _) = rtts(&gw_actions, results);
                let st = stats(&s);
                let ok = st.received > 0;
                lines.push(line(
                    "Gateway",
                    if ok { format!("{} answered {} of {}, average {}", net.get("gateway").str_or(""), st.received, st.sent, ms(st.avg)) } else { format!("{} did not answer", net.get("gateway").str_or("")) },
                    if ok { "good" } else { "bad" },
                    None,
                    "verified",
                ));
                if !ok {
                    verdict = "fail";
                }
            }
            let (_, dns_other) = local_dns(net);
            let internet_on = p.get("internet").truthy();
            let dns_actions: Vec<&Value> = actions.iter().filter(|a| a.get("kind").as_str() == Some("udp")).collect();
            let where_is = |server: &str| if is_public(server) { " (on the internet)" } else { "" };
            if dns_actions.is_empty() {
                let why = if dns_other.is_empty() || internet_on {
                    "This network reports no DNS server.".to_string()
                } else {
                    format!("This device's DNS server ({}) is on the internet, and the internet checks are off, so it was not asked.", dns_other.join(", "))
                };
                lines.push(line("DNS server", "Not checked".into(), "warn", Some(why.clone()), "unavailable"));
                lines.push(line("Internet", "Not checked".into(), "warn", Some(why), "unavailable"));
                if verdict == "pass" {
                    verdict = "partial";
                }
            } else {
                let mut best: Option<(String, Vec<String>, Option<f64>)> = None;
                let mut problems = Vec::new();
                for a in &dns_actions {
                    let (ans, t, what) = dns_answer(a, result_for(results, a.get("id").as_u32().unwrap_or(0)));
                    let server = a.get("dnsServer").str_or("").to_string();
                    match ans {
                        Some(list) if best.is_none() => best = Some((server, list, t)),
                        Some(_) => {}
                        None => problems.push(format!("{server}: {what}")),
                    }
                }
                let asked: Vec<String> = dns_actions.iter().map(|a| a.get("dnsServer").str_or("").to_string()).collect();
                match best {
                    Some((server, list, t)) => {
                        lines.push(line(
                            "DNS server",
                            format!("{server}{} answered{}", where_is(&server), t.map(|t| format!(" in {}", ms(t))).unwrap_or_default()),
                            "good",
                            if problems.is_empty() { None } else { Some(format!("Did not answer: {}.", problems.join("; "))) },
                            "verified",
                        ));
                        let inet = actions.iter().find(|a| a.get("label").as_str() == Some("internet"));
                        let found = !list.is_empty();
                        match inet {
                            Some(a) => {
                                let ip = a.get("ip").str_or("").to_string();
                                let r = result_for(results, a.get("id").as_u32().unwrap_or(0));
                                scope = "internet";
                                match r.filter(|r| r.get("ok").truthy()) {
                                    Some(r) => lines.push(line(
                                        "Internet",
                                        "Works".into(),
                                        "good",
                                        Some(format!("Connected to {PROBE_NAME} ({ip}) on port 443 in {}. Only the connection was made; nothing was sent over it.", ms(r.get("rttMs").as_f64().unwrap_or(0.0)))),
                                        "verified",
                                    )),
                                    None => {
                                        lines.push(line(
                                            "Internet",
                                            "No connection".into(),
                                            "bad",
                                            Some(format!("{server} found {PROBE_NAME} ({ip}), but it did not answer on port 443 within 3 seconds. Web traffic may be blocked, or the internet connection is down.")),
                                            "verified",
                                        ));
                                        if verdict == "pass" {
                                            verdict = "partial";
                                        }
                                    }
                                }
                            }
                            None if internet_on && is_public(&server) => {
                                // A DNS server on the internet answered: that is a real round trip to the internet.
                                scope = "internet";
                                lines.push(line(
                                    "Internet",
                                    if found { "Reachable".into() } else { "Partly reachable".into() },
                                    if found { "good" } else { "warn" },
                                    Some(if found { format!("{server} on the internet answered, but none of the addresses it gave for {PROBE_NAME} could be tried.") } else { format!("{server} on the internet answered, but had no address for {PROBE_NAME}.") }),
                                    "verified",
                                ));
                                if !found && verdict == "pass" {
                                    verdict = "partial";
                                }
                            }
                            None => {
                                lines.push(line(
                                    "Internet",
                                    if found { "Probably working".into() } else { "Probably not working".into() },
                                    if found { "good" } else { "warn" },
                                    Some(if found {
                                        format!("{server} found {PROBE_NAME} ({}). A local DNS server can only do that if it reached a DNS server on the internet, or had the answer saved from earlier.{}", list.join(", "), if internet_on { "" } else { " The internet checks are off, so nothing was sent to the internet." })
                                    } else {
                                        format!("{server} answered but had no address for {PROBE_NAME}, so it may not reach the internet.")
                                    }),
                                    "inferred",
                                ));
                                scope = "internet";
                                if !found && verdict == "pass" {
                                    verdict = "partial";
                                }
                            }
                        }
                    }
                    None => {
                        lines.push(line("DNS server", format!("No answer from {}", asked.join(", ")), "bad", Some(problems.join("; ")), "verified"));
                        lines.push(line("Internet", "Not known".into(), "warn", Some("The DNS server did not answer, so the internet could not be checked.".into()), "unavailable"));
                        verdict = "fail";
                    }
                }
            }
            summary = match verdict {
                "pass" => "Everything checked works.".into(),
                "partial" => "The local network works; part could not be checked.".into(),
                _ => "Something on the local network does not answer.".into(),
            };
        }
        "ping" => {
            let (s, _) = rtts(actions, results);
            let st = stats(&s);
            for (i, x) in s.iter().enumerate() {
                samples.push(obj(vec![("n", (i + 1).into()), ("rttMs", x.map(Value::from).unwrap_or(Value::Null))]));
            }
            let how = actions.first().and_then(|a| result_for(results, a.get("id").as_u32().unwrap_or(0))).and_then(|r| r.get("detail").opt_str());
            lines.push(line("Answered", format!("{} of {} ({:.0}% lost)", st.received, st.sent, st.loss), if st.loss == 0.0 { "good" } else if st.received > 0 { "warn" } else { "bad" }, None, "verified"));
            if st.received > 0 {
                lines.push(line("Fastest, average, slowest", format!("{}, {}, {}", ms(st.min), ms(st.avg), ms(st.max)), "plain", None, "verified"));
                lines.push(line("Variation (jitter)", ms(st.jitter), "plain", Some("The average change from one answer to the next.".into()), "verified"));
            }
            if v.get("host").get("kind").as_str() == Some("android") {
                lines.push(line("Method", "Android's reachability check".into(), "plain", Some("Android sends an ICMP echo where it can, otherwise it tries TCP port 7, and the times include that.".into()), "verified"));
            } else if let Some(h) = how {
                lines.push(line("Method", h, "plain", None, "verified"));
            }
            verdict = if st.received == 0 { "fail" } else if st.loss > 0.0 { "partial" } else { "pass" };
            summary = if st.received == 0 { "No answer.".into() } else { format!("{:.0}% lost, average {}.", st.loss, ms(st.avg)) };
            stats_v = obj(vec![
                ("sent", st.sent.into()),
                ("received", st.received.into()),
                ("lossPercent", st.loss.into()),
                ("minMs", st.min.into()),
                ("avgMs", st.avg.into()),
                ("maxMs", st.max.into()),
                ("jitterMs", st.jitter.into()),
            ]);
        }
        "port" => {
            let (mut open, mut refused, mut silent) = (0, 0, 0);
            // Each kind of answer is explained once, on its first port.
            let mut told = [false; 3];
            let mut once = |k: usize, n: &str| if told[k] { None } else { told[k] = true; Some(n.to_string()) };
            for a in actions {
                let port = a.get("steps").as_arr().first().and_then(|s| s.get("tcp").as_u32()).unwrap_or(0);
                let r = result_for(results, a.get("id").as_u32().unwrap_or(0));
                if cancelled && r.map_or(true, |r| r.get("error").as_str() == Some("stopped")) {
                    continue; // never checked: the test was stopped first
                }
                let (word, tone, note) = match r {
                    Some(r) if r.get("ok").truthy() && r.get("detail").as_str() == Some("open") => {
                        open += 1;
                        (format!("Open, {}", ms(r.get("rttMs").as_f64().unwrap_or(0.0))), "good", once(0, "Open: a program accepted the connection."))
                    }
                    Some(r) if r.get("ok").truthy() => {
                        refused += 1;
                        (format!("Closed, {}", ms(r.get("rttMs").as_f64().unwrap_or(0.0))), "plain", once(1, "Closed: the device answered and refused the connection. It is up; nothing listens on this port."))
                    }
                    _ => {
                        silent += 1;
                        ("No answer".to_string(), "warn", once(2, "No answer: nothing came back within 2 seconds. A firewall, or no device at this address."))
                    }
                };
                lines.push(line(&format!("Port {port}"), word, tone, note, "verified"));
            }
            // Open and Closed are both answers: the check passed when every port answered.
            verdict = if open + refused > 0 && silent == 0 { "pass" } else if open + refused > 0 { "partial" } else { "fail" };
            summary = format!("{open} open, {refused} closed, {silent} no answer.");
        }
        "dns" => {
            if let Some(a) = actions.first() {
                let (ans, t, what) = dns_answer(a, result_for(results, a.get("id").as_u32().unwrap_or(0)));
                let server = a.get("dnsServer").str_or("").to_string();
                let public = is_public(&server);
                if public {
                    scope = "internet";
                }
                lines.push(line("DNS server", format!("{server}{}{}", if public { " (on the internet)" } else { "" }, t.map(|t| format!(", answered in {}", ms(t))).unwrap_or_default()), "plain", if public { Some("A DNS server this device is set to use. This question left your local network.".into()) } else { None }, "verified"));
                match ans {
                    Some(list) if !list.is_empty() => {
                        lines.push(line(if a.get("qtype").as_u32() == Some(12) { "Name" } else { "Addresses" }, list.join(", "), "good", None, "verified"));
                        let all_local = list.iter().all(|x| ipv4::parse_ipv4(x).map(ipv4::is_local).unwrap_or(true));
                        if !all_local {
                            scope = "internet";
                        }
                        summary = list.join(", ");
                    }
                    Some(_) => {
                        lines.push(line("Answer", "No such name".into(), "warn", Some("The server answered that it has no record for this name.".into()), "verified"));
                        verdict = "partial";
                        summary = "No such name.".into();
                    }
                    None => {
                        lines.push(line("Answer", format!("None ({what})"), "bad", None, "verified"));
                        verdict = "fail";
                        summary = format!("No answer ({what}).");
                    }
                }
            }
        }
        "trace" => {
            let r = actions.first().and_then(|a| result_for(results, a.get("id").as_u32().unwrap_or(0)));
            match r.filter(|r| r.get("ok").truthy()) {
                Some(r) => {
                    let hops = parse_trace(r.get("text").str_or(""));
                    for (n, ip, t) in &hops {
                        lines.push(line(&format!("Hop {n}"), match (ip, t) {
                            (Some(ip), Some(t)) => format!("{ip}, {}", ms(*t)),
                            (Some(ip), None) => ip.clone(),
                            _ => "No answer".into(),
                        }, if ip.is_some() { "plain" } else { "warn" }, None, "verified"));
                    }
                    let reached = hops.last().and_then(|h| h.1.clone()) == Some(p.get("target").str_or("").to_string());
                    verdict = if reached { "pass" } else { "partial" };
                    summary = format!("{} hop{}{}", hops.len(), if hops.len() == 1 { "" } else { "s" }, if reached { "" } else { ", target not reached" });
                    lines.push(line("Tool", r.get("tool").str_or("traceroute").to_string(), "plain", None, "verified"));
                }
                None => {
                    lines.push(line("Traceroute", "Did not run".into(), "bad", r.and_then(|r| r.get("error").opt_str()), "verified"));
                    verdict = "fail";
                    summary = "Did not run.".into();
                }
            }
        }
        "speed" => {
            let bytes = v.get("speed").get("bytes").as_f64().unwrap_or(0.0);
            let millis = v.get("speed").get("ms").as_f64().unwrap_or(0.0);
            if bytes > 0.0 && millis > 0.0 {
                let mbps = bytes * 8.0 / millis / 1000.0;
                lines.push(line("Download", format!("{:.1} Mbit/s", mbps), "good", Some(format!("{:.1} MB in {:.2} s from {}.", bytes / 1e6, millis / 1000.0, p.get("target").str_or("the server"))), "verified"));
                summary = format!("{:.1} Mbit/s", mbps);
                stats_v = obj(vec![("bytes", bytes.into()), ("ms", millis.into()), ("mbps", mbps.into())]);
            } else {
                lines.push(line("Download", "Did not finish".into(), "bad", v.get("speed").get("error").opt_str(), "verified"));
                verdict = "fail";
                summary = "Did not finish.".into();
            }
        }
        _ => {}
    }
    if cancelled {
        verdict = "stopped";
        summary = format!("Stopped. {summary}");
    }
    obj(vec![
        ("test", test.into()),
        ("title", title_of(test).into()),
        ("target", p.get("target").clone()),
        ("network", net.get("label").clone()),
        ("startedAt", v.get("startedAt").clone()),
        ("finishedAt", v.get("finishedAt").clone()),
        ("verdict", verdict.into()),
        ("scope", scope.into()),
        ("summary", summary.into()),
        ("lines", Value::Arr(lines)),
        ("samples", Value::Arr(samples)),
        ("stats", stats_v),
        ("platform", v.get("host").get("platform").clone()),
    ])
}

/// Hops from traceroute (Linux, macOS) or tracert (Windows) output, numeric mode.
pub fn parse_trace(text: &str) -> Vec<(u32, Option<String>, Option<f64>)> {
    let mut out = Vec::new();
    for l in text.lines() {
        let t = l.trim();
        let mut words = t.split_whitespace();
        let Some(n) = words.next().and_then(|w| w.parse::<u32>().ok()) else { continue };
        let rest: Vec<&str> = words.collect();
        let ip = rest.iter().map(|w| w.trim_matches(|c| c == '(' || c == ')' || c == '[' || c == ']')).find(|w| ipv4::parse_ipv4(w).is_some()).map(str::to_string);
        let mut t_ms = None;
        for (i, w) in rest.iter().enumerate() {
            let w2 = w.trim_start_matches('<');
            if let Ok(x) = w2.parse::<f64>() {
                if rest.get(i + 1).map(|u| u.starts_with("ms")).unwrap_or(false) {
                    t_ms = Some(x);
                    break;
                }
            } else if let Some(x) = w2.strip_suffix("ms").and_then(|x| x.parse::<f64>().ok()) {
                t_ms = Some(x);
                break;
            }
        }
        out.push((n, ip, t_ms));
    }
    out
}

// ----------------------------------------------------------------- reports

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

pub fn report(v: &Value) -> String {
    let runs = v.get("runs").as_arr();
    let tz = v.get("tzOffsetMin").as_i64().unwrap_or(0);
    let when = |x: &Value| crate::inventory::iso(x.as_i64().unwrap_or(0), tz);
    match v.get("format").str_or("json") {
        "csv" => {
            let mut s = String::from("\u{feff}Started,Finished,Test,Target,Network,Result,Scope,Summary,Details\r\n");
            for r in runs {
                let details: Vec<String> = r.get("lines").as_arr().iter().map(|l| format!("{}: {}", l.get("label").str_or(""), l.get("value").str_or(""))).collect();
                let f = [when(r.get("startedAt")), when(r.get("finishedAt")), r.get("title").str_or("").into(), r.get("target").str_or("").into(), r.get("network").str_or("").into(), r.get("verdict").str_or("").into(), r.get("scope").str_or("").into(), r.get("summary").str_or("").into(), details.join("; ")];
                s.push_str(&f.iter().map(|x| csv_field(x)).collect::<Vec<_>>().join(","));
                s.push_str("\r\n");
            }
            s
        }
        "html" => {
            let mut s = String::new();
            let _ = write!(s, r#"<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Network Diagnostics report</title><style>
body{{margin:0;padding:20px;background:#fff;color:#0b1220;font:17px/1.5 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}}h1{{font-size:26px;margin:0 0 4px}}h2{{font-size:20px;margin:24px 0 6px}}.muted{{color:#334155}}
table{{border-collapse:collapse;width:100%;font-size:15px}}th,td{{text-align:left;padding:6px 8px;border-bottom:1px solid #94a3b8;vertical-align:top}}th{{background:#e2e8f0;width:34%}}
@media (prefers-color-scheme: dark){{body{{background:#0b1220;color:#f1f5f9}}.muted{{color:#cbd5e1}}th{{background:#1e293b}}th,td{{border-color:#475569}}}}</style></head><body>"#);
            let _ = write!(s, "<h1>Network Diagnostics report</h1><p class=\"muted\">Generated {} by Network Administrator. {} test{}. Probes go to devices on the local network. Only the Quick check's internet checks, when on, leave it: a question to the DNS server this device uses, and one connection to port 443.</p>", esc(v.get("generated").str_or("")), runs.len(), if runs.len() == 1 { "" } else { "s" });
            for r in runs {
                let _ = write!(s, "<h2>{}: {}</h2><p class=\"muted\">{} · {} · {} · {}</p><table>", esc(r.get("title").str_or("")), esc(r.get("target").str_or("")), esc(&when(r.get("startedAt"))), esc(r.get("network").str_or("")), esc(r.get("verdict").str_or("")), if r.get("scope").as_str() == Some("internet") { "Internet (inferred)" } else { "Local network" });
                for l in r.get("lines").as_arr() {
                    let _ = write!(s, "<tr><th>{}</th><td>{}{}</td></tr>", esc(l.get("label").str_or("")), esc(l.get("value").str_or("")), l.get("note").as_str().map(|n| format!("<br><span class=\"muted\">{}</span>", esc(n))).unwrap_or_default());
                }
                s.push_str("</table>");
            }
            s.push_str("</body></html>\n");
            s
        }
        _ => obj(vec![("format", FORMAT.into()), ("formatVersion", 1u32.into()), ("appVersion", v.get("appVersion").clone()), ("exportedAt", v.get("now").clone()), ("runs", v.get("runs").clone())]).to_json_pretty(),
    }
}

pub fn call(op: &str, v: &Value) -> Option<Value> {
    Some(match op {
        "diag.tests" => tests(v.get("host"), v.get("network")),
        "diag.plan" => plan(v),
        "diag.next" => next(v),
        "diag.result" => result(v),
        "diag.report" => obj(vec![("text", report(v).into())]),
        "diag.import" => match parse(v.get("text").str_or("")) {
            Ok(f) if f.get("format").as_str() == Some(FORMAT) => obj(vec![("ok", true.into()), ("runs", f.get("runs").clone())]),
            _ => obj(vec![("ok", false.into()), ("message", "This is not a Diagnostics report file from Network Administrator.".into())]),
        },
        _ => return None,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn net(dns: &str) -> Value {
        parse(&format!(r#"{{"label":"Wi-Fi · wlan0 · 192.168.1.0/24","ipv4":"192.168.1.37","gateway":"192.168.1.1","subnet":"192.168.1.0/24","dns":{dns}}}"#)).unwrap()
    }
    fn android() -> Value {
        parse(r#"{"kind":"android","platform":"Android 15 (API 35)"}"#).unwrap()
    }
    fn agent() -> Value {
        parse(r#"{"kind":"agent","server":"node","platform":"linux"}"#).unwrap()
    }
    fn plan_of(test: &str, host: Value, n: Value, options: &str) -> Value {
        let v = obj(vec![("test", test.into()), ("host", host), ("network", n), ("options", parse(options).unwrap())]);
        plan(&v)
    }
    fn dns_reply(id: u16, name: &str, addr: [u8; 4]) -> String {
        let mut m = wire::query(id, name, wire::TYPE_A, false, true).unwrap();
        m[2] = 0x81;
        m[3] = 0x80;
        m[7] = 1; // one answer
        m.extend_from_slice(&[0xc0, 12, 0, 1, 0, 1, 0, 0, 0, 60, 0, 4]);
        m.extend_from_slice(&addr);
        wire::b64_encode(&m)
    }

    #[test]
    fn availability_per_host() {
        let t = tests(&android(), &net(r#"["192.168.1.1"]"#));
        let get = |id: &str| t.get("tests").as_arr().iter().find(|x| x.get("id").as_str() == Some(id)).unwrap().get("available").truthy();
        assert!(get("ping") && get("port") && get("dns") && get("quick"));
        assert!(!get("trace"), "no traceroute on Android");
        assert!(!get("speed"), "speed needs a second device");
        let t = tests(&agent(), &net("[]"));
        assert!(t.get("tests").as_arr().iter().all(|x| x.get("available").truthy() == (x.get("id").as_str() != Some("speed"))), "agent: all but speed (same computer)");
        let b = tests(&parse(r#"{"kind":"browser"}"#).unwrap(), &net("[]"));
        assert!(b.get("tests").as_arr().iter().all(|x| !x.get("available").truthy()));
    }

    #[test]
    fn strictly_local_targets() {
        let p = plan_of("ping", android(), net("[]"), r#"{"target":"8.8.8.8"}"#);
        assert!(!p.get("ok").truthy());
        assert!(p.get("message").str_or("").contains("strictly local"));
        let p = plan_of("ping", android(), net("[]"), r#"{"target":"192.168.1.1","count":3}"#);
        assert_eq!(p.get("actions").as_arr().len(), 3);
        // DNS lookup: the device's own DNS server may be on the internet; any other public server is refused.
        let p = plan_of("dns", android(), net(r#"["8.8.8.8"]"#), r#"{"name":"example.com"}"#);
        assert_eq!(p.get("actions").as_arr()[0].get("dnsServer").as_str(), Some("8.8.8.8"));
        let p = plan_of("dns", android(), net(r#"["8.8.8.8"]"#), r#"{"name":"example.com","server":"1.1.1.1"}"#);
        assert!(!p.get("ok").truthy(), "a public DNS server this device does not use is not asked");
        let p = plan_of("port", android(), net("[]"), r#"{"target":"192.168.1.1","ports":"22, 80,443,80"}"#);
        assert_eq!(p.get("actions").as_arr().len(), 3);
        assert!(!plan_of("port", android(), net("[]"), r#"{"target":"192.168.1.1","ports":"0"}"#).get("ok").truthy());
    }

    /// Results for every planned action: reaches answer, DNS servers give `addr` for the probe name.
    fn answers(p: &Value, addr: [u8; 4], inet_ok: bool) -> Vec<Value> {
        p.get("actions").as_arr().iter().map(|a| {
            let id = a.get("id").as_u32().unwrap();
            match a.get("kind").as_str() {
                Some("udp") => {
                    let server = a.get("dnsServer").str_or("");
                    parse(&format!(r#"{{"id":{id},"ok":true,"packets":[{{"ip":"{server}","port":53,"data":"{}"}}]}}"#, dns_reply(id as u16, PROBE_NAME, addr))).unwrap()
                }
                _ if a.get("label").as_str() == Some("internet") && !inet_ok => parse(&format!(r#"{{"id":{id},"ok":false}}"#)).unwrap(),
                _ => parse(&format!(r#"{{"id":{id},"ok":true,"step":0,"rttMs":3,"detail":"open"}}"#)).unwrap(),
            }
        }).collect()
    }

    fn with_next(p: &Value, results: &[Value]) -> Value {
        let n = next(&obj(vec![("plan", p.clone()), ("results", Value::Arr(results.to_vec()))]));
        let mut q = p.clone();
        if let Value::Obj(ref mut m) = q {
            for (k, v) in m.iter_mut() {
                if k == "actions" {
                    if let Value::Arr(ref mut l) = v {
                        l.extend(n.get("actions").as_arr().iter().cloned());
                    }
                }
            }
        }
        q
    }

    #[test]
    fn quick_check_asks_the_devices_public_dns_then_connects_to_port_443() {
        // Javed's phone, 30 Dec: DNS 9.9.9.9 and 1.1.1.1.
        let n = net(r#"["9.9.9.9","1.1.1.1"]"#);
        let p = plan_of("quick", android(), n.clone(), "{}");
        let dns: Vec<&str> = p.get("actions").as_arr().iter().filter_map(|a| a.get("dnsServer").as_str()).collect();
        assert_eq!(dns, vec!["9.9.9.9", "1.1.1.1"]);
        let first = answers(&p, [93, 184, 215, 14], true);
        let n2 = next(&obj(vec![("plan", p.clone()), ("results", Value::Arr(first.clone()))]));
        let inet = &n2.get("actions").as_arr()[0];
        assert_eq!(inet.get("ip").as_str(), Some("93.184.215.14"));
        assert_eq!(inet.get("purpose").as_str(), Some("internet"));
        assert_eq!(inet.get("steps").as_arr().len(), 1);
        assert_eq!(inet.get("steps").as_arr()[0].get("tcp").as_u32(), Some(443));
        let full = with_next(&p, &first);
        assert_eq!(next(&obj(vec![("plan", full.clone()), ("results", Value::Arr(first.clone()))])).get("actions").as_arr().len(), 0, "asked once");
        let r = result(&obj(vec![("plan", full.clone()), ("results", Value::Arr(answers(&full, [93, 184, 215, 14], true))), ("network", n.clone()), ("host", android())]));
        assert_eq!(r.get("verdict").as_str(), Some("pass"), "{}", r.to_json());
        assert_eq!(r.get("scope").as_str(), Some("internet"));
        let l = |k: &str| r.get("lines").as_arr().iter().find(|x| x.get("label").as_str() == Some(k)).unwrap().clone();
        assert!(l("DNS server").get("value").str_or("").contains("9.9.9.9 (on the internet) answered"));
        assert_eq!(l("Internet").get("value").as_str(), Some("Works"));
        assert_eq!(l("Internet").get("tag").as_str(), Some("verified"));
        // Port 443 does not answer: the DNS part works, web traffic does not.
        let r = result(&obj(vec![("plan", full.clone()), ("results", Value::Arr(answers(&full, [93, 184, 215, 14], false))), ("network", n.clone()), ("host", android())]));
        assert_eq!(r.get("verdict").as_str(), Some("partial"));
        assert_eq!(r.get("lines").as_arr().iter().find(|x| x.get("label").as_str() == Some("Internet")).unwrap().get("value").as_str(), Some("No connection"));
    }

    #[test]
    fn quick_check_with_internet_checks_off_stays_local() {
        let n = net(r#"["8.8.8.8"]"#);
        let p = plan_of("quick", android(), n.clone(), r#"{"internet":false}"#);
        assert_eq!(p.get("actions").as_arr().len(), 3, "gateway only");
        let res = answers(&p, [93, 184, 215, 14], true);
        assert_eq!(next(&obj(vec![("plan", p.clone()), ("results", Value::Arr(res.clone()))])).get("actions").as_arr().len(), 0);
        let r = result(&obj(vec![("plan", p), ("results", Value::Arr(res)), ("network", n), ("host", android())]));
        assert_eq!(r.get("verdict").as_str(), Some("partial"));
        let internet = r.get("lines").as_arr().iter().find(|l| l.get("label").as_str() == Some("Internet")).unwrap();
        assert_eq!(internet.get("value").as_str(), Some("Not checked"));
        assert!(internet.get("note").str_or("").contains("internet checks are off"));
    }

    #[test]
    fn the_internet_check_never_goes_to_a_local_or_odd_address() {
        assert!(is_public("93.184.215.14") && !is_public("192.168.1.1") && !is_public("100.64.1.1") && !is_public("224.0.0.1") && !is_public("0.1.2.3"));
        let n = net(r#"["192.168.1.1"]"#);
        let p = plan_of("quick", android(), n, "{}");
        let res = answers(&p, [10, 0, 0, 5], true); // the name points to a local address
        assert_eq!(next(&obj(vec![("plan", p), ("results", Value::Arr(res))])).get("actions").as_arr().len(), 0);
    }

    #[test]
    fn quick_check_infers_internet_from_local_dns() {
        let n = net(r#"["192.168.1.1"]"#);
        let p = plan_of("quick", android(), n.clone(), r#"{"internet":false}"#);
        let acts = p.get("actions").as_arr().to_vec();
        let dns = acts.iter().find(|a| a.get("kind").as_str() == Some("udp")).unwrap();
        let did = dns.get("id").as_u32().unwrap();
        let mut res: Vec<Value> = acts.iter().filter(|a| a.get("kind").as_str() == Some("reach")).map(|a| parse(&format!(r#"{{"id":{},"ok":true,"step":0,"rttMs":2}}"#, a.get("id").as_u32().unwrap())).unwrap()).collect();
        res.push(parse(&format!(r#"{{"id":{did},"ok":true,"packets":[{{"ip":"192.168.1.1","port":53,"data":"{}"}}]}}"#, dns_reply(did as u16, PROBE_NAME, [93, 184, 215, 14]))).unwrap());
        let r = result(&obj(vec![("plan", p), ("results", Value::Arr(res)), ("network", n), ("host", android())]));
        assert_eq!(r.get("verdict").as_str(), Some("pass"), "{}", r.to_json());
        let internet = r.get("lines").as_arr().iter().find(|l| l.get("label").as_str() == Some("Internet")).unwrap();
        assert_eq!(internet.get("tag").as_str(), Some("inferred"));
        assert!(internet.get("note").str_or("").contains("93.184.215.14"));
    }

    #[test]
    fn ping_stats() {
        let s = stats(&[Some(10.0), None, Some(14.0), Some(12.0)]);
        assert_eq!((s.sent, s.received), (4, 3));
        assert_eq!(s.loss, 25.0);
        assert_eq!((s.min, s.max, s.avg), (10.0, 14.0, 12.0));
        assert_eq!(s.jitter, 3.0);
        let p = plan_of("ping", android(), net("[]"), r#"{"target":"192.168.1.1","count":2}"#);
        let ids: Vec<u32> = p.get("actions").as_arr().iter().map(|a| a.get("id").as_u32().unwrap()).collect();
        let res = Value::Arr(vec![parse(&format!(r#"{{"id":{},"ok":true,"rttMs":5}}"#, ids[0])).unwrap(), parse(&format!(r#"{{"id":{},"ok":false}}"#, ids[1])).unwrap()]);
        let r = result(&obj(vec![("plan", p), ("results", res), ("network", net("[]")), ("host", android())]));
        assert_eq!(r.get("verdict").as_str(), Some("partial"));
        assert_eq!(r.get("stats").get("lossPercent").as_f64(), Some(50.0));
    }

    #[test]
    fn port_results() {
        let p = plan_of("port", agent(), net("[]"), r#"{"target":"192.168.1.20","ports":"22,80,443"}"#);
        let ids: Vec<u32> = p.get("actions").as_arr().iter().map(|a| a.get("id").as_u32().unwrap()).collect();
        let res = Value::Arr(vec![
            parse(&format!(r#"{{"id":{},"ok":true,"rttMs":3,"detail":"open"}}"#, ids[0])).unwrap(),
            parse(&format!(r#"{{"id":{},"ok":true,"rttMs":2,"detail":"refused"}}"#, ids[1])).unwrap(),
            parse(&format!(r#"{{"id":{},"ok":false}}"#, ids[2])).unwrap(),
        ]);
        let r = result(&obj(vec![("plan", p), ("results", res), ("network", net("[]")), ("host", agent())]));
        assert_eq!(r.get("summary").as_str(), Some("1 open, 1 closed, 1 no answer."));
    }

    #[test]
    fn stopped_ping_counts_only_probes_sent() {
        let net = parse(r#"{"label":"Wi-Fi","ipv4":"192.168.1.10","gateway":"192.168.1.1","dns":[]}"#).unwrap();
        let host = parse(r#"{"kind":"android"}"#).unwrap();
        let plan = plan(&parse(&format!(r#"{{"test":"ping","network":{},"host":{},"options":{{"target":"192.168.1.20","count":20}},"firstId":100}}"#, net.to_json(), host.to_json())).unwrap());
        let res = parse(r#"[{"id":100,"ok":true,"rttMs":2},{"id":101,"ok":true,"rttMs":4},{"id":102,"ok":false,"error":"stopped"}]"#).unwrap();
        let v = obj(vec![("plan", plan), ("results", res), ("network", net), ("host", host), ("cancelled", true.into())]);
        let r = result(&v);
        assert_eq!(r.get("verdict").as_str(), Some("stopped"));
        assert_eq!(r.get("stats").get("sent").as_u32(), Some(2));
        assert_eq!(r.get("stats").get("lossPercent").as_f64(), Some(0.0));
        assert_eq!(r.get("samples").as_arr().len(), 2);
    }

    #[test]
    fn traceroute_text() {
        let linux = "traceroute to 192.168.1.20 (192.168.1.20), 15 hops max\n 1  192.168.1.1  0.512 ms  0.4 ms\n 2  * * *\n 3  192.168.1.20  1.2 ms\n";
        let h = parse_trace(linux);
        assert_eq!(h.len(), 3);
        assert_eq!(h[0], (1, Some("192.168.1.1".into()), Some(0.512)));
        assert_eq!(h[1].1, None);
        let win = "\r\nTracing route to 192.168.1.20 over a maximum of 15 hops\r\n\r\n  1    <1 ms    <1 ms    <1 ms  192.168.1.20\r\n\r\nTrace complete.";
        let h = parse_trace(win);
        assert_eq!(h, vec![(1, Some("192.168.1.20".into()), Some(1.0))]);
    }

    #[test]
    fn reports() {
        let run = parse(r#"{"title":"Ping","target":"192.168.1.1","network":"Wi-Fi","verdict":"pass","scope":"local","summary":"=0% lost","startedAt":1000,"lines":[{"label":"Answered","value":"3 of 3"}]}"#).unwrap();
        let v = obj(vec![("runs", Value::Arr(vec![run.clone()])), ("format", "csv".into())]);
        let c = report(&v);
        assert!(c.contains("\"'=0% lost\""));
        let v = obj(vec![("runs", Value::Arr(vec![run])), ("format", "html".into()), ("generated", "now".into())]);
        let h = report(&v);
        assert!(!h.contains("<script") && h.contains("leave it"));
    }
}
