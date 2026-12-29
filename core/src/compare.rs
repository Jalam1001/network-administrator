//! Topology comparison (module 2, v0.5.0): what changed between two sets of
//! Network Discovery results, for example a saved snapshot and the latest scan.
//!
//! Rules, so nothing is claimed that the scans do not show:
//! - Networks are matched by subnet (else by scanned range). A network found
//!   on one side only is listed as not compared, never as "all devices gone".
//! - Devices are matched by MAC address when both sides have one, otherwise
//!   by IP address. A MAC match whose IP changed is reported as such.
//! - Response times change from scan to scan, so they are not compared.

use crate::engine::{Device, MDNS_ONLY, NOT_RESPONDING, REACHABLE};
use crate::ipv4;
use crate::json::{obj, Value};

struct Net {
    key: String,
    label: String,
    devices: Vec<Device>,
}

fn nets(scans: &[Value]) -> Vec<Net> {
    let mut out: Vec<Net> = Vec::new();
    for s in scans {
        let n = s.get("network");
        let key = n.get("subnet").opt_str().or_else(|| s.get("range").opt_str()).unwrap_or_else(|| "unknown".into());
        if out.iter().any(|x| x.key == key) {
            continue;
        }
        let label = n.get("label").opt_str().unwrap_or_else(|| {
            format!("{} · {} · {key}", n.get("transport").str_or("Network"), n.get("interface").str_or("unknown interface"))
        });
        let devices = s.get("devices").as_arr().iter().filter_map(Device::from_value).filter(|d| ipv4::is_local(d.ip)).collect();
        out.push(Net { key, label, devices });
    }
    out
}

fn reach(d: &Device) -> &'static str {
    match d.reachability.as_deref() {
        Some(REACHABLE) => "Reachable",
        Some(MDNS_ONLY) => "Seen via mDNS only",
        Some(NOT_RESPONDING) => "Not responding",
        _ => "Unknown",
    }
}

fn name(d: &Device) -> Option<&str> {
    d.names.first().map(|(n, _)| n.as_str())
}

fn title(d: &Device) -> String {
    if d.is_self {
        return "This device".into();
    }
    name(d).map(str::to_string).unwrap_or_else(|| ipv4::format(d.ip))
}

fn mac_of(d: &Device) -> Option<String> {
    d.mac.as_ref().map(|m| m.to_ascii_lowercase())
}

fn opt(s: Option<&str>) -> String {
    s.map(str::to_string).unwrap_or_else(|| "none".into())
}

fn item(kind: &str, d: &Device, text: String, changes: Vec<Value>) -> Value {
    obj(vec![
        ("kind", kind.into()),
        ("title", title(d).into()),
        ("ip", ipv4::format(d.ip).into()),
        ("text", text.into()),
        ("changes", Value::Arr(changes)),
    ])
}

fn change(field: &str, before: String, after: String) -> Value {
    obj(vec![("field", field.into()), ("before", before.into()), ("after", after.into())])
}

/// Differences between one network's devices before and after.
fn diff(before: &[Device], after: &[Device]) -> (Vec<Value>, Vec<Value>, Vec<Value>, usize, &'static str) {
    let mut used = vec![false; before.len()];
    let mut pairs: Vec<(usize, usize, bool)> = Vec::new(); // (after, before, by_mac)
    // MAC first: a device that changed address is still the same device.
    for (ai, a) in after.iter().enumerate() {
        if let Some(m) = mac_of(a) {
            if let Some(bi) = before.iter().enumerate().position(|(i, b)| !used[i] && mac_of(b).as_deref() == Some(m.as_str())) {
                used[bi] = true;
                pairs.push((ai, bi, true));
            }
        }
    }
    for (ai, a) in after.iter().enumerate() {
        if pairs.iter().any(|p| p.0 == ai) {
            continue;
        }
        if let Some(bi) = before.iter().enumerate().position(|(i, b)| !used[i] && b.ip == a.ip) {
            used[bi] = true;
            pairs.push((ai, bi, false));
        }
    }
    let mut new = Vec::new();
    for (ai, a) in after.iter().enumerate() {
        if !pairs.iter().any(|p| p.0 == ai) {
            new.push(item("new", a, format!("Not in Before. {}: {}.", reach(a), a.method.as_deref().unwrap_or("no method recorded")), Vec::new()));
        }
    }
    let mut gone = Vec::new();
    for (bi, b) in before.iter().enumerate() {
        if !used[bi] {
            gone.push(item("gone", b, "In Before, not found in After.".into(), Vec::new()));
        }
    }
    let mut changed = Vec::new();
    let mut same = 0;
    pairs.sort_by_key(|p| after[p.0].ip);
    for (ai, bi, by_mac) in pairs {
        let (a, b) = (&after[ai], &before[bi]);
        let mut c = Vec::new();
        if b.ip != a.ip {
            c.push(change("IP address", ipv4::format(b.ip), ipv4::format(a.ip)));
        }
        if name(b) != name(a) {
            c.push(change("Hostname", opt(name(b)), opt(name(a))));
        }
        if !by_mac {
            if let (Some(mb), Some(ma)) = (mac_of(b), mac_of(a)) {
                if mb != ma {
                    c.push(change("MAC address", mb, ma));
                }
            } else if mac_of(b).is_some() != mac_of(a).is_some() {
                c.push(change("MAC address", opt(mac_of(b).as_deref()), opt(mac_of(a).as_deref())));
            }
        }
        if reach(b) != reach(a) {
            c.push(change("Reachability", reach(b).into(), reach(a).into()));
        }
        let mut sb = b.services.clone();
        let mut sa = a.services.clone();
        sb.sort();
        sa.sort();
        if sb != sa {
            let j = |v: &[String]| if v.is_empty() { "none".to_string() } else { v.join(", ") };
            c.push(change("mDNS services", j(&sb), j(&sa)));
        }
        if b.is_gateway != a.is_gateway {
            c.push(change("Gateway", (if b.is_gateway { "yes" } else { "no" }).into(), (if a.is_gateway { "yes" } else { "no" }).into()));
        }
        if c.is_empty() {
            same += 1;
        } else {
            let text = c
                .iter()
                .map(|v| format!("{}: {} → {}", v.get("field").str_or(""), v.get("before").str_or(""), v.get("after").str_or("")))
                .collect::<Vec<_>>()
                .join("; ");
            changed.push(item("changed", a, text, c));
        }
    }
    (new, gone, changed, same, "mac then ip")
}

/// Compare two sets of scans (each a list of Discovery snapshots, one per network).
pub fn compare(before: &[Value], after: &[Value]) -> Value {
    let bn = nets(before);
    let an = nets(after);
    let mut networks = Vec::new();
    let mut only = Vec::new();
    let (mut tn, mut tg, mut tc, mut ts) = (0usize, 0usize, 0usize, 0usize);
    let mut all_new = Vec::new();
    let mut all_gone = Vec::new();
    let mut all_changed = Vec::new();
    for a in &an {
        match bn.iter().find(|b| b.key == a.key) {
            Some(b) => {
                let (new, gone, changed, same, _) = diff(&b.devices, &a.devices);
                tn += new.len();
                tg += gone.len();
                tc += changed.len();
                ts += same;
                networks.push(obj(vec![
                    ("key", a.key.clone().into()),
                    ("label", a.label.clone().into()),
                    ("new", new.len().into()),
                    ("gone", gone.len().into()),
                    ("changed", changed.len().into()),
                    ("same", same.into()),
                ]));
                all_new.extend(new);
                all_gone.extend(gone);
                all_changed.extend(changed);
            }
            None => only.push(obj(vec![("label", a.label.clone().into()), ("side", "after".into())])),
        }
    }
    for b in &bn {
        if !an.iter().any(|a| a.key == b.key) {
            only.push(obj(vec![("label", b.label.clone().into()), ("side", "before".into())]));
        }
    }
    obj(vec![
        ("summary", obj(vec![("new", tn.into()), ("gone", tg.into()), ("changed", tc.into()), ("same", ts.into())])),
        ("networks", Value::Arr(networks)),
        ("notCompared", Value::Arr(only)),
        ("new", Value::Arr(all_new)),
        ("gone", Value::Arr(all_gone)),
        ("changed", Value::Arr(all_changed)),
        (
            "rules",
            "Devices are matched by MAC address when both scans have one, otherwise by IP address. Response times change from scan to scan, so they are not compared.".into(),
        ),
    ])
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::json::parse;

    fn scan(devs: &str) -> Value {
        parse(&format!(
            r#"{{"phase":"complete","range":"192.168.1.0/24","network":{{"id":"wlan0|192.168.1.0/24","interface":"wlan0","subnet":"192.168.1.0/24","transport":"Wi-Fi","label":"Wi-Fi · wlan0 · 192.168.1.0/24"}},"devices":[{devs}]}}"#
        ))
        .unwrap()
    }

    #[test]
    fn new_gone_changed_same() {
        let b = scan(r#"{"ip":"192.168.1.1","reachability":"reachable","rttMs":2,"isGateway":true},
            {"ip":"192.168.1.31","reachability":"reachable","names":[{"name":"nas-old.lan","source":"Reverse DNS"}]},
            {"ip":"192.168.1.60","reachability":"reachable"},{"ip":"192.168.1.70","reachability":"reachable"}"#);
        let a = scan(r#"{"ip":"192.168.1.1","reachability":"reachable","rttMs":9,"isGateway":true},
            {"ip":"192.168.1.31","reachability":"reachable","names":[{"name":"nas.lan","source":"Reverse DNS"}]},
            {"ip":"192.168.1.60","reachability":"not_responding"},{"ip":"192.168.1.52","reachability":"reachable","method":"ICMP echo reply"}"#);
        let r = compare(&[b], &[a]);
        let s = r.get("summary");
        assert_eq!((s.get("new").as_u32(), s.get("gone").as_u32(), s.get("changed").as_u32(), s.get("same").as_u32()), (Some(1), Some(1), Some(2), Some(1)));
        assert_eq!(r.get("new").as_arr()[0].get("ip").as_str(), Some("192.168.1.52"));
        assert_eq!(r.get("gone").as_arr()[0].get("ip").as_str(), Some("192.168.1.70"));
        let ch = r.get("changed").as_arr();
        assert_eq!(ch[0].get("text").as_str(), Some("Hostname: nas-old.lan → nas.lan"));
        assert_eq!(ch[1].get("text").as_str(), Some("Reachability: Reachable → Not responding"));
    }

    #[test]
    fn mac_match_reports_new_address() {
        let b = scan(r#"{"ip":"192.168.1.20","reachability":"reachable","mac":"3C:52:82:1A:44:09"}"#);
        let a = scan(r#"{"ip":"192.168.1.21","reachability":"reachable","mac":"3c:52:82:1a:44:09"}"#);
        let r = compare(&[b], &[a]);
        assert_eq!(r.get("summary").get("changed").as_u32(), Some(1));
        assert_eq!(r.get("summary").get("new").as_u32(), Some(0));
        assert_eq!(r.get("changed").as_arr()[0].get("text").as_str(), Some("IP address: 192.168.1.20 → 192.168.1.21"));
    }

    #[test]
    fn network_on_one_side_is_not_compared() {
        let b = scan(r#"{"ip":"192.168.1.1","reachability":"reachable"}"#);
        let vpn = parse(r#"{"range":"10.8.0.0/24","network":{"subnet":"10.8.0.0/24","interface":"tun0","transport":"VPN"},"devices":[{"ip":"10.8.0.1","reachability":"reachable"}]}"#).unwrap();
        let r = compare(&[b.clone()], &[b, vpn]);
        assert_eq!(r.get("summary").get("new").as_u32(), Some(0));
        let nc = r.get("notCompared").as_arr();
        assert_eq!(nc.len(), 1);
        assert_eq!(nc[0].get("side").as_str(), Some("after"));
    }
}
