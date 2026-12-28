//! Turns what a host reports about its networks into the network records the
//! screens show: subnet, default scan range, label and the same notes v0.3.0
//! showed. Hosts report raw values only; every derived value is made here.

use crate::ipv4;
use crate::json::{obj, strs, Value};

/// Connection types the screens know. Anything else is shown as reported.
pub fn transport_label(t: &str) -> String {
    match t.to_ascii_lowercase().as_str() {
        "wifi" | "wi-fi" | "wlan" => "Wi-Fi".into(),
        "ethernet" | "eth" => "Ethernet".into(),
        "vpn" => "VPN".into(),
        "cellular" | "mobile" => "Cellular".into(),
        "loopback" => "Loopback".into(),
        "" => "Unknown".into(),
        _ => t.to_string(),
    }
}

/// Stable id of a network: interface and subnet. Saved scans and topology
/// snapshots use it to tell networks apart.
pub fn network_id(interface: &str, subnet: &str) -> String {
    format!("{interface}|{subnet}")
}

/// Describe one network the host reported. Input keys: interface, ipv4,
/// prefixLength, gateway, transport, dns, selfMac, isDefault.
pub fn describe(raw: &Value, host: &Value) -> Value {
    let iface = raw.get("interface").opt_str();
    let ip = raw.get("ipv4").as_str().and_then(ipv4::parse_ipv4);
    let prefix = raw.get("prefixLength").as_u32().filter(|p| *p <= 32);
    let gw = raw.get("gateway").as_str().and_then(ipv4::parse_ipv4).filter(|g| *g != 0);
    let transport = transport_label(raw.get("transport").str_or(""));
    let dns: Vec<String> = raw.get("dns").as_arr().iter().filter_map(|d| d.opt_str()).collect();
    let mut notes: Vec<String> = Vec::new();
    let available = ip.is_some() && prefix.is_some();
    let subnet = match (ip, prefix) {
        (Some(a), Some(p)) => Some(ipv4::subnet(a, p)),
        _ => None,
    };
    let suggested = match (ip, prefix) {
        (Some(a), Some(p)) => ipv4::suggest(a, p),
        _ => None,
    };
    if !available {
        notes.push("This network has no IPv4 address.".into());
    }
    if available && suggested.is_none() {
        notes.push("This network uses addresses outside private, link-local and loopback space. Discovery only scans those ranges, so no default range is offered.".into());
    }
    match transport.as_str() {
        "Cellular" => notes.push("This network is cellular. Discovery is meant for Wi-Fi or Ethernet networks you administer.".into()),
        "VPN" => notes.push("This is a VPN. Results describe the VPN's address range, not the local Wi-Fi.".into()),
        _ => {}
    }
    if raw.get("privateDns").truthy() {
        notes.push("Private DNS is active, so reverse DNS names from the router may be missing.".into());
    }
    if gw.is_none() && available {
        notes.push("No default gateway is reported for this network.".into());
    }
    if host.get("kind").as_str() == Some("android") {
        notes.push("Android does not give apps this device's own MAC address.".into());
    }
    for n in raw.get("notes").as_arr() {
        if let Some(s) = n.opt_str() {
            notes.push(s);
        }
    }
    let iface_s = iface.clone().unwrap_or_else(|| "unknown".into());
    let id = network_id(&iface_s, subnet.as_deref().unwrap_or("none"));
    let label = format!(
        "{transport} · {iface_s}{}",
        subnet.as_deref().map(|s| format!(" · {s}")).unwrap_or_default()
    );
    obj(vec![
        ("id", id.into()),
        ("label", label.into()),
        ("available", available.into()),
        ("interface", iface.into()),
        ("ipv4", ip.map(ipv4::format).into()),
        ("prefixLength", prefix.into()),
        ("subnet", subnet.into()),
        ("gateway", gw.map(ipv4::format).into()),
        ("transport", transport.into()),
        ("dns", strs(&dns)),
        ("selfMac", raw.get("selfMac").opt_str().map(|s| s.to_ascii_lowercase()).into()),
        ("suggestedRange", suggested.into()),
        ("isDefault", raw.get("isDefault").truthy().into()),
        ("source", host.get("source").opt_str().into()),
        ("notes", strs(&notes)),
    ])
}

/// Describe everything a host reported: { kind, platform, source, networks:[...] }.
/// The default network comes first, then the others in the order reported.
pub fn describe_all(host: &Value) -> Value {
    let mut nets: Vec<Value> = host.get("networks").as_arr().iter().map(|n| describe(n, host)).collect();
    nets.sort_by_key(|n| !n.get("isDefault").truthy());
    // Drop exact duplicates (same interface and subnet) some hosts report twice.
    let mut seen: Vec<String> = Vec::new();
    nets.retain(|n| {
        let id = n.get("id").str_or("").to_string();
        if seen.contains(&id) {
            false
        } else {
            seen.push(id);
            true
        }
    });
    let mut notes: Vec<String> = host.get("notes").as_arr().iter().filter_map(|n| n.opt_str()).collect();
    if nets.is_empty() {
        notes.push("No active network. Connect to Wi-Fi or Ethernet.".into());
    }
    obj(vec![
        ("kind", host.get("kind").opt_str().into()),
        ("platform", host.get("platform").opt_str().into()),
        ("source", host.get("source").opt_str().into()),
        ("networks", Value::Arr(nets)),
        ("notes", strs(&notes)),
    ])
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::json::parse;

    #[test]
    fn describes_wifi_and_vpn() {
        let host = parse(r#"{"kind":"android","platform":"Android 15 (API 35)","source":"ConnectivityManager",
          "networks":[
            {"interface":"tun0","ipv4":"10.8.0.2","prefixLength":24,"transport":"vpn","dns":["10.8.0.1"]},
            {"interface":"wlan0","ipv4":"192.168.1.37","prefixLength":24,"gateway":"192.168.1.1","transport":"wifi","dns":["192.168.1.1"],"isDefault":true}
          ]}"#).unwrap();
        let d = describe_all(&host);
        let nets = d.get("networks").as_arr();
        assert_eq!(nets.len(), 2);
        assert_eq!(nets[0].get("interface").as_str(), Some("wlan0"));
        assert_eq!(nets[0].get("subnet").as_str(), Some("192.168.1.0/24"));
        assert_eq!(nets[0].get("suggestedRange").as_str(), Some("192.168.1.0/24"));
        assert_eq!(nets[0].get("label").as_str(), Some("Wi-Fi · wlan0 · 192.168.1.0/24"));
        assert_eq!(nets[0].get("id").as_str(), Some("wlan0|192.168.1.0/24"));
        assert_eq!(nets[1].get("transport").as_str(), Some("VPN"));
        let vnotes = nets[1].get("notes").to_json();
        assert!(vnotes.contains("VPN"), "{vnotes}");
        assert!(vnotes.contains("No default gateway"), "{vnotes}");
    }

    #[test]
    fn public_and_missing() {
        let host = parse(r#"{"networks":[{"interface":"eth0","ipv4":"8.8.4.4","prefixLength":24},{"interface":"x"}]}"#).unwrap();
        let d = describe_all(&host);
        let nets = d.get("networks").as_arr();
        assert!(nets[0].get("suggestedRange").is_null());
        assert!(nets[0].get("notes").to_json().contains("outside private"));
        assert!(!nets[1].get("available").truthy());
        let none = describe_all(&parse(r#"{"networks":[]}"#).unwrap());
        assert!(none.get("notes").to_json().contains("No active network"));
    }
}
