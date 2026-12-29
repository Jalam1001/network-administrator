//! Network Topology (module 2). Builds a map from Network Discovery results:
//! one group per network (interface and subnet), this device, the gateway
//! and every discovered device, and the relationships between them.
//!
//! Rule: nothing is invented. A relationship is "verified" only when the
//! operating system reported it or a device answered a probe; everything
//! else is "inferred" and says so. Lines are network-layer relationships.
//! No physical link (cable, switch port, access point) is ever drawn, because
//! no method available without root can observe one.

use std::fmt::Write as _;

use crate::engine::{Device, MDNS_ONLY, NOT_RESPONDING, REACHABLE};
use crate::ipv4;
use crate::json::{self, obj, strs, Value};

pub const FORMAT: &str = "network-administrator-topology";
pub const FORMAT_VERSION: u32 = 1;

// Layout constants, in SVG user units (CSS pixels at 100 % zoom).
const NODE_W: f64 = 168.0;
const NODE_H: f64 = 64.0;
const GAP_X: f64 = 30.0;
/// Room left of each device column for the subnet's drop line.
const INDENT: f64 = 18.0;
const GAP_Y: f64 = 24.0;
const PAD: f64 = 20.0;
const HEAD_H: f64 = 56.0;
const GROUP_GAP: f64 = 32.0;

#[derive(Clone, Debug)]
pub struct Node {
    pub id: String,
    pub group: String,
    pub role: &'static str, // self, gateway, device, segment
    pub ip: Option<u32>,
    pub device: Option<Device>,
    pub label: String,
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
    pub note: Option<String>,
}

#[derive(Clone, Debug)]
pub struct Edge {
    pub from: String,
    pub to: String,
    pub verified: bool,
    pub rel: &'static str,
    pub label: String,
    pub evidence: String,
    /// Drawn on the map by default. Inferred routing lines are drawn only on request.
    pub primary: bool,
}

#[derive(Clone, Debug)]
pub struct Group {
    pub id: String,
    pub label: String,
    pub transport: String,
    pub interface: Option<String>,
    pub subnet: Option<String>,
    pub range: Option<String>,
    pub self_ip: Option<u32>,
    pub gateway: Option<u32>,
    pub scanned_at: Option<i64>,
    pub phase: Option<String>,
    pub routed: bool,
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
}

#[derive(Debug, Default)]
pub struct Model {
    pub groups: Vec<Group>,
    pub nodes: Vec<Node>,
    pub edges: Vec<Edge>,
    pub notes: Vec<String>,
    pub width: f64,
    pub height: f64,
}

fn reach_text(d: &Device) -> &'static str {
    match d.reachability.as_deref() {
        Some(REACHABLE) => "Reachable",
        Some(MDNS_ONLY) => "Seen via mDNS only",
        Some(NOT_RESPONDING) => "Not responding",
        _ => "Unknown",
    }
}

fn name_of(d: &Device) -> Option<&str> {
    d.names.first().map(|(n, _)| n.as_str())
}

fn subnet_of(net: &Value) -> Option<(u32, u32)> {
    let s = net.get("subnet").as_str()?;
    let (a, p) = s.split_once('/')?;
    Some((ipv4::parse_ipv4(a)?, p.parse().ok().filter(|p: &u32| *p <= 32)?))
}

fn in_subnet(ip: u32, sn: Option<(u32, u32)>) -> bool {
    match sn {
        Some((net, p)) => ip & ipv4::prefix_mask(p) == net & ipv4::prefix_mask(p),
        None => false,
    }
}

/// Build the topology model from saved or live scans (one per network).
/// Each scan is a Discovery snapshot; its "network" record names the network.
pub fn build(scans: &[Value], cols_hint: u32) -> Model {
    let mut m = Model::default();
    let mut self_nodes: Vec<String> = Vec::new();
    for scan in scans {
        let net = scan.get("network");
        let devices: Vec<Device> = scan
            .get("devices")
            .as_arr()
            .iter()
            .filter_map(Device::from_value)
            .filter(|d| ipv4::is_local(d.ip))
            .collect();
        let sn = subnet_of(net);
        let iface = net.get("interface").opt_str();
        let transport = net.get("transport").opt_str().unwrap_or_else(|| "Unknown".into());
        let self_ip = net.get("ipv4").as_str().and_then(ipv4::parse_ipv4).or_else(|| devices.iter().find(|d| d.is_self).map(|d| d.ip));
        let gateway = net.get("gateway").as_str().and_then(ipv4::parse_ipv4).or_else(|| devices.iter().find(|d| d.is_gateway).map(|d| d.ip));
        let subnet_text = net.get("subnet").opt_str();
        let gid = net
            .get("id")
            .opt_str()
            .unwrap_or_else(|| format!("{}|{}", iface.clone().unwrap_or_else(|| "unknown".into()), scan.get("range").str_or("unknown")));
        if m.groups.iter().any(|g| g.id == gid) {
            m.notes.push(format!("Two results for {gid}; only the first is shown."));
            continue;
        }
        let label = net.get("label").opt_str().unwrap_or_else(|| match (&subnet_text, scan.get("range").as_str()) {
            (Some(s), _) => format!("{transport} · {} · {s}", iface.clone().unwrap_or_else(|| "unknown interface".into())),
            (None, Some(r)) => format!("Scanned range {r}"),
            _ => "Network".into(),
        });
        let scanned_at = scan.get("finishedAt").as_i64().or(scan.get("savedAt").as_i64());
        let phase = scan.get("phase").opt_str();
        let os = if scan.get("platform").as_str().map(|p| p.starts_with("Android")).unwrap_or(false) { "Android" } else { "the operating system" };

        // Devices outside the network's subnet (a routed range the user typed) get a group of their own.
        let (inside, outside): (Vec<Device>, Vec<Device>) = if sn.is_some() { devices.into_iter().partition(|d| in_subnet(d.ip, sn)) } else { (devices, Vec::new()) };

        let seg = format!("{gid}/segment");
        m.groups.push(Group {
            id: gid.clone(),
            label: label.clone(),
            transport: transport.clone(),
            interface: iface.clone(),
            subnet: subnet_text.clone().or_else(|| scan.get("range").opt_str()),
            range: scan.get("range").opt_str(),
            self_ip,
            gateway,
            scanned_at,
            phase: phase.clone(),
            routed: false,
            x: 0.0,
            y: 0.0,
            w: 0.0,
            h: 0.0,
        });
        m.nodes.push(Node {
            id: seg.clone(),
            group: gid.clone(),
            role: "segment",
            ip: None,
            device: None,
            label: subnet_text.clone().unwrap_or_else(|| "Subnet unknown".into()),
            x: 0.0,
            y: 0.0,
            w: 0.0,
            h: 0.0,
            note: None,
        });
        let iface_txt = iface.clone().unwrap_or_else(|| "an unknown interface".into());
        let subnet_txt = subnet_text.clone().unwrap_or_else(|| "this subnet".into());

        // This device: always known from the operating system when it reported an address.
        if let Some(sip) = self_ip {
            let id = format!("{gid}/{}", ipv4::format(sip));
            let dev = inside.iter().find(|d| d.ip == sip).cloned();
            m.nodes.push(Node {
                id: id.clone(),
                group: gid.clone(),
                role: "self",
                ip: Some(sip),
                label: "This device".into(),
                note: if dev.is_none() { Some("Not in the scanned range".into()) } else { None },
                device: dev,
                x: 0.0,
                y: 0.0,
                w: 0.0,
                h: 0.0,
            });
            let evidence = if net.get("ipv4").is_null() {
                "Marked as this device in the saved scan".to_string()
            } else {
                format!("{os} reports address {}/{} on {iface_txt}", ipv4::format(sip), net.get("prefixLength").as_u32().map(|p| p.to_string()).unwrap_or_else(|| "?".into()))
            };
            m.edges.push(Edge { from: id.clone(), to: seg.clone(), verified: true, rel: "member", label: format!("On {subnet_txt}"), evidence, primary: true });
            self_nodes.push(id);
        }

        // The gateway: from the default route, whether or not it answered.
        let gw_id = gateway.map(|g| format!("{gid}/{}", ipv4::format(g)));
        if let (Some(g), Some(gid_node)) = (gateway, gw_id.clone()) {
            if Some(g) != self_ip {
                let dev = inside.iter().find(|d| d.ip == g).cloned();
                let answered = dev.as_ref().map(|d| d.reachability.as_deref() != Some(NOT_RESPONDING) && d.reachability.is_some()).unwrap_or(false);
                let route = if net.get("gateway").is_null() {
                    "Marked as the gateway in the saved scan".to_string()
                } else {
                    format!("{os} reports a default route via {} on {iface_txt}", ipv4::format(g))
                };
                let evidence = match &dev {
                    Some(d) if answered => format!("{route}. {}", d.method.clone().unwrap_or_else(|| "Answered a probe".into())),
                    Some(_) => format!("{route}. Did not answer the last probe"),
                    None => format!("{route}. Not found by the scan"),
                };
                m.nodes.push(Node {
                    id: gid_node.clone(),
                    group: gid.clone(),
                    role: "gateway",
                    ip: Some(g),
                    label: dev.as_ref().and_then(name_of).map(str::to_string).unwrap_or_else(|| "Gateway".into()),
                    note: if dev.is_none() { Some("Not found by the scan".into()) } else { None },
                    device: dev,
                    x: 0.0,
                    y: 0.0,
                    w: 0.0,
                    h: 0.0,
                });
                m.edges.push(Edge { from: gid_node.clone(), to: seg.clone(), verified: true, rel: "gateway", label: "Default gateway".into(), evidence, primary: true });
            }
        }

        for d in inside.iter().filter(|d| Some(d.ip) != self_ip && Some(d.ip) != gateway) {
            let id = format!("{gid}/{}", ipv4::format(d.ip));
            let (verified, evidence) = match d.reachability.as_deref() {
                Some(REACHABLE) => (true, format!("{} at an address in {subnet_txt}", d.method.clone().unwrap_or_else(|| "Answered a probe".into()))),
                Some(MDNS_ONLY) => (true, format!("Answered mDNS from an address in {subnet_txt}")),
                Some(NOT_RESPONDING) => (false, "Did not answer at the last refresh; listed from an earlier scan".into()),
                _ => (false, "Listed in the saved result without a recorded answer".into()),
            };
            m.nodes.push(Node {
                id: id.clone(),
                group: gid.clone(),
                role: "device",
                ip: Some(d.ip),
                label: name_of(d).map(str::to_string).unwrap_or_else(|| ipv4::format(d.ip)),
                note: None,
                device: Some(d.clone()),
                x: 0.0,
                y: 0.0,
                w: 0.0,
                h: 0.0,
            });
            m.edges.push(Edge { from: id.clone(), to: seg.clone(), verified, rel: "member", label: format!("On {subnet_txt}"), evidence, primary: true });
            if let Some(gwn) = &gw_id {
                m.edges.push(Edge {
                    from: id.clone(),
                    to: gwn.clone(),
                    verified: false,
                    rel: "routes-via",
                    label: "Probably routes through the gateway".into(),
                    evidence: format!("Same subnet as the gateway, so it probably uses it for traffic leaving {subnet_txt}. Not observed: no method here can see another device's routes"),
                    primary: false,
                });
            }
        }

        if !outside.is_empty() {
            let rid = format!("{gid}/routed");
            let rseg = format!("{rid}/segment");
            let range = scan.get("range").opt_str().unwrap_or_else(|| "another range".into());
            m.groups.push(Group {
                id: rid.clone(),
                label: format!("Scanned range {range}, outside {subnet_txt}, through {iface_txt}"),
                transport: transport.clone(),
                interface: iface.clone(),
                subnet: Some(range.clone()),
                range: Some(range.clone()),
                self_ip: None,
                gateway: None,
                scanned_at,
                phase: phase.clone(),
                routed: true,
                x: 0.0,
                y: 0.0,
                w: 0.0,
                h: 0.0,
            });
            m.nodes.push(Node { id: rseg.clone(), group: rid.clone(), role: "segment", ip: None, device: None, label: range.clone(), x: 0.0, y: 0.0, w: 0.0, h: 0.0, note: None });
            if let Some(gwn) = &gw_id {
                m.edges.push(Edge {
                    from: rseg.clone(),
                    to: gwn.clone(),
                    verified: false,
                    rel: "routed",
                    label: "Reached through the gateway".into(),
                    evidence: "These addresses are outside this device's subnet, so traffic to them follows the routing table, normally through the default gateway. The path itself was not observed".into(),
                    primary: true,
                });
            }
            for d in &outside {
                let id = format!("{rid}/{}", ipv4::format(d.ip));
                let (verified, evidence) = match d.reachability.as_deref() {
                    Some(REACHABLE) => (true, format!("{} from this device (routed)", d.method.clone().unwrap_or_else(|| "Answered a probe".into()))),
                    Some(MDNS_ONLY) => (true, "Answered mDNS".to_string()),
                    _ => (false, "Did not answer at the last refresh; listed from an earlier scan".into()),
                };
                m.nodes.push(Node {
                    id: id.clone(),
                    group: rid.clone(),
                    role: "device",
                    ip: Some(d.ip),
                    label: name_of(d).map(str::to_string).unwrap_or_else(|| ipv4::format(d.ip)),
                    note: None,
                    device: Some(d.clone()),
                    x: 0.0,
                    y: 0.0,
                    w: 0.0,
                    h: 0.0,
                });
                m.edges.push(Edge { from: id, to: rseg.clone(), verified, rel: "member", label: format!("In {range}"), evidence, primary: true });
            }
        }
    }
    // One device, several networks: its address on each network is the same device.
    for pair in self_nodes.windows(2) {
        m.edges.push(Edge {
            from: pair[0].clone(),
            to: pair[1].clone(),
            verified: true,
            rel: "same-device",
            label: "Same device".into(),
            evidence: "Both addresses belong to this device, on different interfaces".into(),
            primary: true,
        });
    }
    if scans.is_empty() {
        m.notes.push("No scan results yet. Run a scan in Network Discovery first.".into());
    }
    layout(&mut m, cols_hint.clamp(1, 8));
    m
}

/// Deterministic layout: groups stacked in one column; inside each group the
/// gateway and this device above the subnet bar, other devices in rows below.
fn layout(m: &mut Model, cols: u32) {
    let cols = cols as f64;
    let inner_w = INDENT + cols * NODE_W + (cols - 1.0) * GAP_X;
    let group_w = inner_w + 2.0 * PAD;
    let mut y = 0.0;
    for gi in 0..m.groups.len() {
        let gid = m.groups[gi].id.clone();
        let gx = 0.0;
        let top_ids: Vec<usize> = m.nodes.iter().enumerate().filter(|(_, n)| n.group == gid && (n.role == "self" || n.role == "gateway")).map(|(i, _)| i).collect();
        let dev_ids: Vec<usize> = m.nodes.iter().enumerate().filter(|(_, n)| n.group == gid && n.role == "device").map(|(i, _)| i).collect();
        let mut cy = y + HEAD_H;
        // Top row: this device on the left, the gateway beside it.
        let mut order = top_ids.clone();
        order.sort_by_key(|&i| if m.nodes[i].role == "self" { 0 } else { 1 });
        for (k, &i) in order.iter().enumerate() {
            m.nodes[i].x = gx + PAD + INDENT + k as f64 * (NODE_W + GAP_X);
            m.nodes[i].y = cy;
            m.nodes[i].w = NODE_W;
            m.nodes[i].h = NODE_H;
        }
        if !order.is_empty() {
            cy += NODE_H + GAP_Y;
        }
        // The subnet bar.
        if let Some(seg) = m.nodes.iter_mut().find(|n| n.group == gid && n.role == "segment") {
            seg.x = gx + PAD;
            seg.y = cy;
            seg.w = inner_w;
            seg.h = 6.0;
        }
        cy += 6.0 + GAP_Y;
        let rows = ((dev_ids.len() as f64) / cols).ceil();
        for (k, &i) in dev_ids.iter().enumerate() {
            let c = (k as f64) % cols;
            let r = ((k as f64) / cols).floor();
            m.nodes[i].x = gx + PAD + INDENT + c * (NODE_W + GAP_X);
            m.nodes[i].y = cy + r * (NODE_H + GAP_Y);
            m.nodes[i].w = NODE_W;
            m.nodes[i].h = NODE_H;
        }
        if rows > 0.0 {
            cy += rows * (NODE_H + GAP_Y) - GAP_Y;
        } else {
            cy += 20.0; // room for "No other devices found"
        }
        let g = &mut m.groups[gi];
        g.x = gx;
        g.y = y;
        g.w = group_w;
        g.h = cy + PAD - y;
        y = cy + PAD + GROUP_GAP;
    }
    m.width = if m.groups.is_empty() { group_w } else { group_w };
    m.height = (y - GROUP_GAP).max(120.0);
}

fn node_by<'a>(m: &'a Model, id: &str) -> Option<&'a Node> {
    m.nodes.iter().find(|n| n.id == id)
}

// ----------------------------------------------------------------- JSON form

pub fn device_value(d: &Device) -> Value {
    d.to_value(None)
}

pub fn to_value(m: &Model) -> Value {
    let verified = m.edges.iter().filter(|e| e.verified).count();
    let devices = m.nodes.iter().filter(|n| n.role != "segment").count();
    obj(vec![
        ("width", m.width.into()),
        ("height", m.height.into()),
        (
            "groups",
            Value::Arr(
                m.groups
                    .iter()
                    .map(|g| {
                        let count = m.nodes.iter().filter(|n| n.group == g.id && n.role != "segment").count();
                        obj(vec![
                            ("id", g.id.clone().into()),
                            ("label", g.label.clone().into()),
                            ("transport", g.transport.clone().into()),
                            ("interface", g.interface.clone().into()),
                            ("subnet", g.subnet.clone().into()),
                            ("range", g.range.clone().into()),
                            ("selfIp", g.self_ip.map(ipv4::format).into()),
                            ("gateway", g.gateway.map(ipv4::format).into()),
                            ("scannedAt", g.scanned_at.into()),
                            ("phase", g.phase.clone().into()),
                            ("routed", g.routed.into()),
                            ("nodeCount", count.into()),
                            ("box", obj(vec![("x", g.x.into()), ("y", g.y.into()), ("w", g.w.into()), ("h", g.h.into())])),
                        ])
                    })
                    .collect(),
            ),
        ),
        (
            "nodes",
            Value::Arr(
                m.nodes
                    .iter()
                    .map(|n| {
                        obj(vec![
                            ("id", n.id.clone().into()),
                            ("group", n.group.clone().into()),
                            ("role", n.role.into()),
                            ("ip", n.ip.map(ipv4::format).into()),
                            ("label", n.label.clone().into()),
                            ("note", n.note.clone().into()),
                            ("reachability", n.device.as_ref().and_then(|d| d.reachability.clone()).into()),
                            ("box", obj(vec![("x", n.x.into()), ("y", n.y.into()), ("w", n.w.into()), ("h", n.h.into())])),
                        ])
                    })
                    .collect(),
            ),
        ),
        (
            "edges",
            Value::Arr(
                m.edges
                    .iter()
                    .map(|e| {
                        obj(vec![
                            ("from", e.from.clone().into()),
                            ("to", e.to.clone().into()),
                            ("kind", if e.verified { "verified" } else { "inferred" }.into()),
                            ("relation", e.rel.into()),
                            ("label", e.label.clone().into()),
                            ("evidence", e.evidence.clone().into()),
                            ("drawnByDefault", e.primary.into()),
                        ])
                    })
                    .collect(),
            ),
        ),
        (
            "stats",
            obj(vec![
                ("groups", m.groups.len().into()),
                ("devices", devices.into()),
                ("verified", verified.into()),
                ("inferred", (m.edges.len() - verified).into()),
            ]),
        ),
        ("notes", strs(&m.notes)),
    ])
}

/// Rows for the device details sheet: label, value and where it came from.
pub fn details(m: &Model, id: &str) -> Option<Value> {
    let n = node_by(m, id)?;
    let g = m.groups.iter().find(|g| g.id == n.group)?;
    let unknown = |s: Option<String>| s.unwrap_or_else(|| "Unknown".into());
    let mut rows: Vec<Value> = Vec::new();
    let row = |rows: &mut Vec<Value>, label: &str, value: String, source: Option<String>| {
        rows.push(obj(vec![("label", label.into()), ("value", value.into()), ("source", source.into())]));
    };
    let role = match n.role {
        "self" => "This device",
        "gateway" => "Default gateway",
        "segment" => "Subnet",
        _ => "Device",
    };
    row(&mut rows, "Role", role.into(), None);
    if let Some(ip) = n.ip {
        row(&mut rows, "IP address", ipv4::format(ip), None);
    }
    if n.role == "segment" {
        row(&mut rows, "Subnet", unknown(g.subnet.clone()), None);
        row(&mut rows, "Devices", m.nodes.iter().filter(|x| x.group == g.id && x.role != "segment").count().to_string(), None);
    }
    match &n.device {
        Some(d) => {
            row(&mut rows, "Hostname", unknown(name_of(d).map(str::to_string)), d.names.first().map(|(_, s)| s.clone()));
            for (name, src) in d.names.iter().skip(1) {
                row(&mut rows, "Other name", name.clone(), Some(src.clone()));
            }
            row(&mut rows, "MAC address", unknown(d.mac.clone()), d.mac_source.clone());
            row(&mut rows, "Manufacturer", "Unknown".into(), d.manufacturer_note.clone());
            row(&mut rows, "Reachability", reach_text(d).into(), None);
            row(&mut rows, "Detected by", unknown(d.method.clone()), None);
            row(&mut rows, "Response time", d.rtt_ms.map(|r| format!("{r} ms")).unwrap_or_else(|| "Unknown".into()), None);
            row(&mut rows, "Services", if d.services.is_empty() { "None seen".into() } else { d.services.join(", ") }, if d.services.is_empty() { None } else { Some("mDNS".into()) });
        }
        None if n.role != "segment" => {
            row(&mut rows, "Hostname", "Unknown".into(), None);
            row(&mut rows, "MAC address", "Unknown".into(), None);
            row(&mut rows, "Found by the scan", n.note.clone().unwrap_or_else(|| "No".into()), None);
        }
        None => {}
    }
    row(&mut rows, "Network", g.label.clone(), None);
    let rels: Vec<Value> = m
        .edges
        .iter()
        .filter(|e| e.from == n.id || e.to == n.id)
        .map(|e| {
            let other = if e.from == n.id { &e.to } else { &e.from };
            let other_label = node_by(m, other)
                .map(|o| match (o.role, o.ip) {
                    ("segment", _) => format!("subnet {}", o.label),
                    (_, Some(ip)) if o.label != ipv4::format(ip) => format!("{} ({})", o.label, ipv4::format(ip)),
                    (_, Some(ip)) => ipv4::format(ip),
                    _ => o.label.clone(),
                })
                .unwrap_or_else(|| other.clone());
            obj(vec![
                ("kind", if e.verified { "verified" } else { "inferred" }.into()),
                ("label", e.label.clone().into()),
                ("with", other_label.into()),
                ("evidence", e.evidence.clone().into()),
            ])
        })
        .collect();
    Some(obj(vec![
        ("id", n.id.clone().into()),
        ("title", if n.role == "segment" { format!("Subnet {}", n.label) } else { n.label.clone() }.into()),
        ("rows", Value::Arr(rows)),
        ("relationships", Value::Arr(rels)),
    ]))
}

// ------------------------------------------------------------------ drawing

struct Palette {
    bg: &'static str,
    text: &'static str,
    muted: &'static str,
    group_fill: &'static str,
    group_stroke: &'static str,
    verified: &'static str,
    inferred: &'static str,
    self_fill: &'static str,
    self_stroke: &'static str,
    gw_fill: &'static str,
    gw_stroke: &'static str,
    dev_fill: &'static str,
    dev_stroke: &'static str,
    off_fill: &'static str,
    off_stroke: &'static str,
    select: &'static str,
    new_fill: &'static str,
    new_text: &'static str,
    chg_fill: &'static str,
    chg_text: &'static str,
}

// Contrast checked against WCAG 2.2: body text 7:1 or more on its fill,
// lines and outlines 3:1 or more against the group fill.
const LIGHT: Palette = Palette {
    bg: "#ffffff",
    text: "#0b1220",
    muted: "#334155",
    group_fill: "#f1f5f9",
    group_stroke: "#475569",
    verified: "#0b1220",
    inferred: "#9a3412",
    self_fill: "#dbeafe",
    self_stroke: "#1d4ed8",
    gw_fill: "#dcfce7",
    gw_stroke: "#15803d",
    dev_fill: "#ffffff",
    dev_stroke: "#334155",
    off_fill: "#e2e8f0",
    off_stroke: "#475569",
    select: "#a21caf",
    new_fill: "#dcfce7",
    new_text: "#166534",
    chg_fill: "#fef3c7",
    chg_text: "#92400e",
};

const DARK: Palette = Palette {
    bg: "#0b1220",
    text: "#f8fafc",
    muted: "#cbd5e1",
    group_fill: "#111827",
    group_stroke: "#94a3b8",
    verified: "#f8fafc",
    inferred: "#fdba74",
    self_fill: "#1e3a8a",
    self_stroke: "#93c5fd",
    gw_fill: "#14532d",
    gw_stroke: "#86efac",
    dev_fill: "#0f172a",
    dev_stroke: "#cbd5e1",
    off_fill: "#1f2937",
    off_stroke: "#94a3b8",
    select: "#f0abfc",
    new_fill: "#14532d",
    new_text: "#86efac",
    chg_fill: "#451a03",
    chg_text: "#fcd34d",
};

pub fn esc(s: &str) -> String {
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

fn clip(s: &str, n: usize) -> String {
    if s.chars().count() <= n {
        s.to_string()
    } else {
        let mut t: String = s.chars().take(n - 1).collect();
        t.push('…');
        t
    }
}

pub struct DrawOptions<'a> {
    pub dark: bool,
    pub selected: Option<&'a str>,
    pub show_inferred: bool,
    pub labels_by_name: bool,
    /// Interactive: adds data-node attributes and focusable nodes for the app.
    pub interactive: bool,
    pub title: &'a str,
    /// Comparison marks on the After map: (IP address, "new" or "changed").
    pub marks: Vec<(String, String)>,
}

fn icon(out: &mut String, role: &str, x: f64, y: f64, color: &str) {
    // 24 x 24 glyphs, stroke only, drawn at (x, y).
    let path = match role {
        "self" => "M7 2h10a2 2 0 0 1 2 2v16a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2zM10 18h4",
        "gateway" => "M3 14h18v6H3zM7 17h.01M11 17h.01M8 10a6 6 0 0 1 8 0M5 7a10 10 0 0 1 14 0M12 14v-2",
        _ => "M3 5h18v11H3zM8 20h8M12 16v4",
    };
    let _ = write!(
        out,
        r#"<path d="{path}" transform="translate({x:.0},{y:.0})" fill="none" stroke="{color}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>"#
    );
}

fn anchor_top(n: &Node) -> (f64, f64) {
    (n.x + n.w / 2.0, n.y)
}
fn anchor_bottom(n: &Node) -> (f64, f64) {
    (n.x + n.w / 2.0, n.y + n.h)
}

pub fn svg(m: &Model, o: &DrawOptions) -> String {
    let p = if o.dark { &DARK } else { &LIGHT };
    let w = m.width.max(360.0);
    let h = m.height.max(120.0);
    let mut s = String::with_capacity(8192 + m.nodes.len() * 900);
    let _ = write!(
        s,
        r#"<svg xmlns="http://www.w3.org/2000/svg" viewBox="-12 -12 {:.0} {:.0}" width="{:.0}" height="{:.0}" role="{}" aria-labelledby="topo-title" font-family="system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif">"#,
        w + 24.0,
        h + 24.0,
        w + 24.0,
        h + 24.0,
        // In the app the devices are buttons, so the map is a group that screen readers can enter; an export is a picture.
        if o.interactive { "group" } else { "img" }
    );
    let _ = write!(s, r#"<title id="topo-title">{}</title>"#, esc(o.title));
    let _ = write!(s, r#"<rect x="-12" y="-12" width="{:.0}" height="{:.0}" fill="{}"/>"#, w + 24.0, h + 24.0, p.bg);
    if m.groups.is_empty() {
        let _ = write!(s, r#"<text x="12" y="48" font-size="18" fill="{}">No scan results yet. Run a scan in Network Discovery first.</text></svg>"#, p.text);
        return s;
    }
    for g in &m.groups {
        let _ = write!(
            s,
            r#"<rect x="{:.0}" y="{:.0}" width="{:.0}" height="{:.0}" rx="14" fill="{}" stroke="{}" stroke-width="2"{}/>"#,
            g.x,
            g.y,
            g.w,
            g.h,
            p.group_fill,
            p.group_stroke,
            if g.routed { r#" stroke-dasharray="8 6""# } else { "" }
        );
        let _ = write!(s, r#"<text x="{:.0}" y="{:.0}" font-size="17" font-weight="700" fill="{}">{}</text>"#, g.x + PAD, g.y + 26.0, p.text, esc(&clip(&g.label, 64)));
        let mut sub = String::new();
        let count = m.nodes.iter().filter(|n| n.group == g.id && n.role != "segment").count();
        let _ = write!(sub, "{count} on the map");
        if let Some(gw) = g.gateway {
            let _ = write!(sub, " · gateway {}", ipv4::format(gw));
        }
        if let Some(r) = &g.range {
            if g.subnet.as_deref() != Some(r.as_str()) {
                let _ = write!(sub, " · scanned {r}");
            }
        }
        if g.phase.as_deref() == Some("cancelled") {
            sub.push_str(" · scan was stopped early");
        }
        let _ = write!(s, r#"<text x="{:.0}" y="{:.0}" font-size="14" fill="{}">{}</text>"#, g.x + PAD, g.y + 46.0, p.muted, esc(&clip(&sub, 52)));
    }
    // Lines first, so nodes sit on top of them.
    for e in &m.edges {
        if !e.primary && !o.show_inferred {
            continue;
        }
        let (Some(a), Some(b)) = (node_by(m, &e.from), node_by(m, &e.to)) else { continue };
        let color = if e.verified { p.verified } else { p.inferred };
        let dash = if e.verified { "" } else { r#" stroke-dasharray="7 6""# };
        let d = match (a.role, b.role, e.rel) {
            (_, "segment", _) if a.y < b.y => {
                let (x, y) = anchor_bottom(a);
                format!("M{x:.0},{y:.0}V{:.0}", b.y + b.h / 2.0)
            }
            (_, "segment", _) => {
                // Below the bar: a short line from the column's drop line to the device.
                let y = a.y + a.h / 2.0;
                format!("M{:.0},{y:.0}H{:.0}", a.x - INDENT + 2.0, a.x)
            }
            ("segment", _, "routed") => {
                let (x, y) = anchor_bottom(b);
                format!("M{:.0},{:.0}C{:.0},{:.0} {x:.0},{:.0} {x:.0},{y:.0}", a.x + a.w - 24.0, a.y, a.x + a.w - 24.0, a.y - 60.0, y + 60.0)
            }
            (_, _, "same-device") => {
                let (x1, y1) = (a.x, a.y + a.h / 2.0);
                let (x2, y2) = (b.x, b.y + b.h / 2.0);
                format!("M{x1:.0},{y1:.0}H-4V{y2:.0}H{x2:.0}")
            }
            _ => {
                let (x1, y1) = anchor_top(a);
                let (x2, y2) = anchor_bottom(b);
                format!("M{x1:.0},{y1:.0}C{x1:.0},{:.0} {x2:.0},{:.0} {x2:.0},{y2:.0}", y1 - 30.0, y2 + 30.0)
            }
        };
        let _ = write!(
            s,
            r#"<path d="{d}" fill="none" stroke="{color}" stroke-width="{}"{dash}><title>{}</title></path>"#,
            if e.verified { "2.5" } else { "2" },
            esc(&format!("{} ({}): {}", e.label, if e.verified { "verified" } else { "inferred" }, e.evidence))
        );
    }
    for n in &m.nodes {
        if n.role == "segment" {
            let _ = write!(s, r#"<rect x="{:.0}" y="{:.0}" width="{:.0}" height="{:.0}" rx="3" fill="{}"/>"#, n.x, n.y, n.w, n.h, p.verified);
            // The subnet continues down beside each column of devices.
            let mut cols: Vec<(f64, f64)> = Vec::new();
            for d in m.nodes.iter().filter(|x| x.group == n.group && x.role == "device") {
                let bottom = d.y + d.h / 2.0;
                match cols.iter_mut().find(|c| (c.0 - d.x).abs() < 1.0) {
                    Some(c) => c.1 = c.1.max(bottom),
                    None => cols.push((d.x, bottom)),
                }
            }
            for (x, bottom) in cols {
                let _ = write!(s, r#"<path d="M{:.0},{:.0}V{bottom:.0}" stroke="{}" stroke-width="4" stroke-linecap="round"/>"#, x - INDENT + 2.0, n.y + 3.0, p.verified);
            }
            let _ = write!(s, r#"<text x="{:.0}" y="{:.0}" font-size="13" text-anchor="end" fill="{}">subnet {}</text>"#, n.x + n.w, n.y - 6.0, p.muted, esc(&n.label));
            let devices = m.nodes.iter().filter(|x| x.group == n.group && x.role == "device").count();
            if devices == 0 {
                let _ = write!(s, r#"<text x="{:.0}" y="{:.0}" font-size="14" fill="{}">No other devices found</text>"#, n.x, n.y + 32.0, p.muted);
            }
            continue;
        }
        let off = n.device.as_ref().map(|d| d.reachability.as_deref() == Some(NOT_RESPONDING)).unwrap_or(n.role == "gateway");
        let (fill, stroke) = match n.role {
            "self" => (p.self_fill, p.self_stroke),
            "gateway" if !off => (p.gw_fill, p.gw_stroke),
            _ if off => (p.off_fill, p.off_stroke),
            _ => (p.dev_fill, p.dev_stroke),
        };
        let selected = o.selected == Some(n.id.as_str());
        if o.interactive {
            let _ = write!(s, r#"<g data-node="{}" tabindex="0" role="button" aria-label="{}">"#, esc(&n.id), esc(&format!("{} {}", n.label, n.ip.map(ipv4::format).unwrap_or_default())));
        } else {
            s.push_str("<g>");
        }
        if selected {
            let _ = write!(s, r#"<rect x="{:.0}" y="{:.0}" width="{:.0}" height="{:.0}" rx="14" fill="none" stroke="{}" stroke-width="4"/>"#, n.x - 5.0, n.y - 5.0, n.w + 10.0, n.h + 10.0, p.select);
        }
        let _ = write!(
            s,
            r#"<rect x="{:.0}" y="{:.0}" width="{:.0}" height="{:.0}" rx="10" fill="{fill}" stroke="{stroke}" stroke-width="2"{}/>"#,
            n.x,
            n.y,
            n.w,
            n.h,
            if off { r#" stroke-dasharray="5 4""# } else { "" }
        );
        icon(&mut s, n.role, n.x + 10.0, n.y + 20.0, stroke);
        let ip_text_m = n.ip.map(ipv4::format).unwrap_or_default();
        if let Some((_, kind)) = o.marks.iter().find(|(ip, _)| *ip == ip_text_m) {
            let (f, t, word) = if kind == "new" { (p.new_fill, p.new_text, "New") } else { (p.chg_fill, p.chg_text, "Changed") };
            let _ = write!(s, r#"<rect x="{:.0}" y="{:.0}" width="{:.0}" height="{:.0}" rx="11" fill="none" stroke="{t}" stroke-width="3"/>"#, n.x - 3.0, n.y - 3.0, n.w + 6.0, n.h + 6.0);
            let bw = if kind == "new" { 50.0 } else { 80.0 };
            let _ = write!(s, r#"<rect x="{:.0}" y="{:.0}" width="{bw:.0}" height="22" rx="11" fill="{f}" stroke="{t}" stroke-width="1.5"/>"#, n.x + n.w - bw - 6.0, n.y - 16.0);
            let _ = write!(s, r#"<text x="{:.0}" y="{:.0}" font-size="13" font-weight="700" text-anchor="middle" fill="{t}">{word}</text>"#, n.x + n.w - bw / 2.0 - 6.0, n.y);
        }
        let ip_text = n.ip.map(ipv4::format).unwrap_or_default();
        let primary = if o.labels_by_name || n.role != "device" { n.label.clone() } else { ip_text.clone() };
        let secondary = match (n.role, o.labels_by_name) {
            ("device", false) => n.device.as_ref().and_then(name_of).map(str::to_string).unwrap_or_else(|| "No name found".into()),
            _ => ip_text.clone(),
        };
        let third = if let Some(note) = &n.note {
            note.clone()
        } else if let Some(d) = &n.device {
            match d.reachability.as_deref() {
                Some(MDNS_ONLY) => "mDNS only".into(),
                Some(NOT_RESPONDING) => "Not responding".into(),
                _ => d.rtt_ms.map(|r| format!("{r} ms")).unwrap_or_default(),
            }
        } else {
            String::new()
        };
        let _ = write!(s, r#"<text x="{:.0}" y="{:.0}" font-size="15" font-weight="700" fill="{}">{}</text>"#, n.x + 42.0, n.y + 22.0, p.text, esc(&clip(&primary, 15)));
        let _ = write!(s, r#"<text x="{:.0}" y="{:.0}" font-size="14" fill="{}">{}</text>"#, n.x + 42.0, n.y + 41.0, p.text, esc(&clip(&secondary, 16)));
        if !third.is_empty() {
            let _ = write!(s, r#"<text x="{:.0}" y="{:.0}" font-size="12" fill="{}">{}</text>"#, n.x + 42.0, n.y + 57.0, p.muted, esc(&clip(&third, 19)));
        }
        s.push_str("</g>");
    }
    s.push_str("</svg>");
    s
}

/// Standalone HTML: the map, a legend and a full device table. No scripts,
/// no external files, so it opens anywhere and can be archived.
pub fn html(m: &Model, title: &str, generated: &str, source: &str, dark: bool) -> String {
    let p = if dark { &DARK } else { &LIGHT };
    let map = svg(m, &DrawOptions { dark, selected: None, show_inferred: true, labels_by_name: true, interactive: false, title, marks: Vec::new() });
    let mut s = String::with_capacity(map.len() + 16384);
    let _ = write!(
        s,
        r#"<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>{t}</title><style>
body{{margin:0;padding:20px;background:{bg};color:{text};font:17px/1.5 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}}
h1{{font-size:26px;margin:0 0 4px}}h2{{font-size:20px;margin:28px 0 8px}}p{{margin:4px 0}}.muted{{color:{muted}}}
.map{{overflow:auto;border:2px solid {gs};border-radius:12px;margin:16px 0}}.map svg{{display:block;max-width:none}}
table{{border-collapse:collapse;width:100%;font-size:15px}}th,td{{text-align:left;padding:8px;border-bottom:1px solid {gs};vertical-align:top}}th{{background:{gf}}}
.legend span{{display:inline-block;margin-right:18px}}.v{{border-top:3px solid {ver};width:28px;display:inline-block;vertical-align:middle}}.i{{border-top:3px dashed {inf};width:28px;display:inline-block;vertical-align:middle}}
code{{font-size:15px}}</style></head><body>"#,
        t = esc(title),
        bg = p.bg,
        text = p.text,
        muted = p.muted,
        gs = p.group_stroke,
        gf = p.group_fill,
        ver = p.verified,
        inf = p.inferred
    );
    let _ = write!(s, "<h1>{}</h1><p class=\"muted\">Generated {} by Network Administrator from {}.</p>", esc(title), esc(generated), esc(source));
    s.push_str("<p class=\"legend\"><span><i class=\"v\"></i> Verified: reported by the operating system or seen in an answer</span><span><i class=\"i\"></i> Inferred: probable, not observed</span></p>");
    s.push_str("<p>Lines show network relationships found by Network Discovery. They are not cables: no physical connection can be observed without root access, so none is drawn.</p>");
    let _ = write!(s, "<div class=\"map\">{map}</div>");
    for g in &m.groups {
        let _ = write!(s, "<h2>{}</h2>", esc(&g.label));
        s.push_str("<table><thead><tr><th>Role</th><th>IP address</th><th>Hostname</th><th>MAC address</th><th>Manufacturer</th><th>Reachability</th><th>Detected by</th><th>Response</th></tr></thead><tbody>");
        for n in m.nodes.iter().filter(|n| n.group == g.id && n.role != "segment") {
            let role = match n.role {
                "self" => "This device",
                "gateway" => "Gateway",
                _ => "Device",
            };
            let u = |v: Option<String>| esc(&v.unwrap_or_else(|| "Unknown".into()));
            let d = n.device.as_ref();
            let _ = write!(
                s,
                "<tr><td>{role}</td><td><code>{}</code></td><td>{}</td><td><code>{}</code></td><td>Unknown</td><td>{}</td><td>{}</td><td>{}</td></tr>",
                esc(&n.ip.map(ipv4::format).unwrap_or_default()),
                u(d.and_then(name_of).map(str::to_string)),
                u(d.and_then(|d| d.mac.clone())),
                esc(d.map(reach_text).unwrap_or(n.note.as_deref().unwrap_or("Unknown"))),
                u(d.and_then(|d| d.method.clone())),
                u(d.and_then(|d| d.rtt_ms).map(|r| format!("{r} ms"))),
            );
        }
        s.push_str("</tbody></table>");
    }
    s.push_str("<h2>Relationships</h2><table><thead><tr><th>From</th><th>To</th><th>Kind</th><th>Evidence</th></tr></thead><tbody>");
    for e in &m.edges {
        let name = |id: &str| node_by(m, id).map(|n| match (n.role, n.ip) {
            ("segment", _) => format!("subnet {}", n.label),
            (_, Some(ip)) => format!("{} ({})", n.label, ipv4::format(ip)),
            _ => n.label.clone(),
        });
        let _ = write!(
            s,
            "<tr><td>{}</td><td>{}</td><td>{}</td><td>{}</td></tr>",
            esc(&name(&e.from).unwrap_or_default()),
            esc(&name(&e.to).unwrap_or_default()),
            if e.verified { "Verified" } else { "Inferred" },
            esc(&format!("{}. {}", e.label, e.evidence))
        );
    }
    s.push_str("</tbody></table>");
    for n in &m.notes {
        let _ = write!(s, "<p class=\"muted\">{}</p>", esc(n));
    }
    s.push_str("<p class=\"muted\">Manufacturer is Unknown because no openly licensed vendor (OUI) database is bundled.</p></body></html>\n");
    s
}

/// A snapshot file: the scans the map was built from, plus the model for
/// readers that do not want to rebuild it. Import rebuilds from the scans.
pub fn snapshot_file(scans: &[Value], name: &str, created_at: i64, app_version: &str, core_version: &str, cols: u32) -> Value {
    let m = build(scans, cols);
    obj(vec![
        ("format", FORMAT.into()),
        ("formatVersion", FORMAT_VERSION.into()),
        ("app", "Network Administrator".into()),
        ("appVersion", app_version.into()),
        ("coreVersion", core_version.into()),
        ("name", name.into()),
        ("createdAt", created_at.into()),
        ("scans", Value::Arr(scans.to_vec())),
        ("topology", to_value(&m)),
    ])
}

/// Check a snapshot file and return its scans. Anything that is not a scan
/// with local IPv4 devices is refused.
pub fn read_snapshot(text: &str) -> Result<Value, String> {
    if text.len() > 8 * 1024 * 1024 {
        return Err("The file is larger than 8 MB.".into());
    }
    let v = json::parse(text).map_err(|e| format!("Not a JSON file ({e})."))?;
    if v.get("format").as_str() != Some(FORMAT) {
        return Err("Not a Network Administrator topology snapshot.".into());
    }
    match v.get("formatVersion").as_u32() {
        Some(1) => {}
        Some(n) => return Err(format!("Snapshot format version {n} is newer than this app understands.")),
        None => return Err("The snapshot has no format version.".into()),
    }
    let scans = v.get("scans").as_arr();
    if scans.is_empty() || scans.len() > 16 {
        return Err("The snapshot must hold between 1 and 16 scans.".into());
    }
    for s in scans {
        let devs = s.get("devices").as_arr();
        if devs.len() > 4096 {
            return Err("A scan in the snapshot has too many devices.".into());
        }
        for d in devs {
            let ok = d.get("ip").as_str().and_then(ipv4::parse_ipv4).map(ipv4::is_local).unwrap_or(false);
            if !ok {
                return Err("The snapshot lists an address outside private, link-local and loopback space.".into());
            }
        }
    }
    Ok(obj(vec![
        ("name", v.get("name").opt_str().unwrap_or_else(|| "Imported snapshot".into()).into()),
        ("createdAt", v.get("createdAt").as_i64().into()),
        ("appVersion", v.get("appVersion").opt_str().into()),
        ("scans", Value::Arr(scans.to_vec())),
    ]))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::json::parse;

    fn scan() -> Value {
        parse(r#"{"phase":"complete","range":"192.168.1.0/24","finishedAt":1700000000000,"platform":"Android 15 (API 35)",
          "network":{"id":"wlan0|192.168.1.0/24","label":"Wi-Fi · wlan0 · 192.168.1.0/24","interface":"wlan0","ipv4":"192.168.1.5","prefixLength":24,"subnet":"192.168.1.0/24","gateway":"192.168.1.1","transport":"Wi-Fi"},
          "devices":[
            {"ip":"192.168.1.1","reachability":"reachable","method":"TCP port 80 open","rttMs":2,"isGateway":true,"names":[{"name":"router.lan","source":"Reverse DNS"}]},
            {"ip":"192.168.1.5","reachability":"reachable","method":"isReachable","isSelf":true},
            {"ip":"192.168.1.9","reachability":"mdns_only","method":"Answered mDNS only","names":[{"name":"printer.local","source":"mDNS"}],"services":["_ipp._tcp"]},
            {"ip":"192.168.1.20","reachability":"not_responding","method":"No answer to any probe during refresh"},
            {"ip":"192.168.1.30","reachability":"reachable","method":"TCP port 22 refused (host is up)","mac":"00:1a:2b:3c:4d:5e","macSource":"NetBIOS node status"}
          ]}"#).unwrap()
    }

    fn vpn() -> Value {
        parse(r#"{"phase":"complete","range":"10.8.0.0/24","network":{"id":"tun0|10.8.0.0/24","interface":"tun0","ipv4":"10.8.0.2","prefixLength":24,"subnet":"10.8.0.0/24","transport":"VPN"},
          "devices":[{"ip":"10.8.0.1","reachability":"reachable","method":"TCP port 443 open"},{"ip":"10.8.0.2","reachability":"reachable","isSelf":true}]}"#).unwrap()
    }

    #[test]
    fn builds_groups_roles_and_honest_edges() {
        let m = build(&[scan()], 2);
        assert_eq!(m.groups.len(), 1);
        let roles: Vec<(&str, &str)> = m.nodes.iter().map(|n| (n.role, n.label.as_str())).collect();
        assert!(roles.contains(&("self", "This device")));
        assert!(roles.contains(&("gateway", "router.lan")));
        assert!(roles.contains(&("device", "printer.local")));
        assert!(roles.contains(&("device", "192.168.1.30")));
        assert_eq!(m.nodes.iter().filter(|n| n.role == "segment").count(), 1);
        let member = |ip: &str| m.edges.iter().find(|e| e.from.ends_with(&format!("/{ip}")) && e.rel == "member" || e.from.ends_with(&format!("/{ip}")) && e.rel == "gateway").unwrap();
        assert!(member("192.168.1.5").verified);
        assert!(member("192.168.1.1").verified);
        assert!(member("192.168.1.1").evidence.contains("Android reports a default route via 192.168.1.1 on wlan0"));
        assert!(member("192.168.1.9").verified);
        assert!(member("192.168.1.9").evidence.contains("mDNS"));
        assert!(!member("192.168.1.20").verified, "a silent device is not verified");
        // Every routing relationship to the gateway is inferred and hidden by default.
        let routes: Vec<&Edge> = m.edges.iter().filter(|e| e.rel == "routes-via").collect();
        assert_eq!(routes.len(), 3);
        assert!(routes.iter().all(|e| !e.verified && !e.primary));
        // No physical-link relation exists at all.
        assert!(m.edges.iter().all(|e| ["member", "gateway", "routes-via", "routed", "same-device"].contains(&e.rel)));
        assert!(m.edges.iter().all(|e| !e.evidence.to_lowercase().contains("cable")));
    }

    #[test]
    fn gateway_from_os_route_even_if_not_found() {
        let mut s = scan();
        s.set("devices", parse(r#"[{"ip":"192.168.1.5","reachability":"reachable","isSelf":true}]"#).unwrap());
        let m = build(&[s], 2);
        let gw = m.nodes.iter().find(|n| n.role == "gateway").unwrap();
        assert_eq!(gw.note.as_deref(), Some("Not found by the scan"));
        let e = m.edges.iter().find(|e| e.rel == "gateway").unwrap();
        assert!(e.verified);
        assert!(e.evidence.ends_with("Not found by the scan"));
    }

    #[test]
    fn several_networks_and_same_device() {
        let m = build(&[scan(), vpn()], 3);
        assert_eq!(m.groups.len(), 2);
        assert!(m.groups[1].label.contains("VPN"));
        let same: Vec<&Edge> = m.edges.iter().filter(|e| e.rel == "same-device").collect();
        assert_eq!(same.len(), 1);
        assert!(same[0].verified);
        assert!(m.groups[1].y > m.groups[0].y + m.groups[0].h);
        // No gateway on the VPN: no gateway node, no routing guess.
        assert!(!m.nodes.iter().any(|n| n.group == "tun0|10.8.0.0/24" && n.role == "gateway"));
    }

    #[test]
    fn routed_range_gets_its_own_group() {
        let mut s = scan();
        s.set("range", "10.20.0.0/24".into());
        s.set("devices", parse(r#"[{"ip":"10.20.0.7","reachability":"reachable","method":"TCP port 443 open"}]"#).unwrap());
        let m = build(&[s], 2);
        assert_eq!(m.groups.len(), 2);
        assert!(m.groups[1].routed);
        let r = m.edges.iter().find(|e| e.rel == "routed").unwrap();
        assert!(!r.verified);
    }

    #[test]
    fn layout_has_no_overlaps() {
        let mut big = scan();
        let devs: Vec<Value> = (2..60).map(|i| parse(&format!(r#"{{"ip":"192.168.1.{i}","reachability":"reachable"}}"#)).unwrap()).collect();
        big.set("devices", Value::Arr(devs));
        let m = build(&[big, vpn()], 3);
        let boxes: Vec<&Node> = m.nodes.iter().filter(|n| n.role != "segment").collect();
        for (i, a) in boxes.iter().enumerate() {
            for b in &boxes[i + 1..] {
                let overlap = a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
                assert!(!overlap, "{} overlaps {}", a.id, b.id);
            }
            let g = m.groups.iter().find(|g| g.id == a.group).unwrap();
            assert!(a.x >= g.x && a.x + a.w <= g.x + g.w && a.y >= g.y && a.y + a.h <= g.y + g.h, "{} outside its group", a.id);
        }
    }

    #[test]
    fn svg_and_html_are_escaped_and_complete() {
        let mut s = scan();
        s.set("devices", parse(r#"[{"ip":"192.168.1.40","reachability":"reachable","names":[{"name":"<script>alert(1)</script>","source":"mDNS"}]}]"#).unwrap());
        let m = build(&[s], 2);
        let svg_text = svg(&m, &DrawOptions { dark: false, selected: Some("wlan0|192.168.1.0/24/192.168.1.40"), show_inferred: true, labels_by_name: true, interactive: true, title: "Map", marks: Vec::new() });
        assert!(!svg_text.contains("<script>"));
        assert!(svg_text.contains("&lt;script&gt;"));
        assert!(svg_text.contains(r#"data-node="wlan0|192.168.1.0/24/192.168.1.40""#));
        assert!(svg_text.contains("stroke-dasharray"), "inferred lines are dashed");
        assert!(svg_text.starts_with("<svg") && svg_text.ends_with("</svg>"));
        let h = html(&m, "Home <network>", "28 Dec 2026, 12:00", "the latest scan", true);
        assert!(h.starts_with("<!doctype html>"));
        assert!(!h.contains("<script"));
        assert!(h.contains("Home &lt;network&gt;"));
        assert!(h.contains("They are not cables"));
        assert!(h.contains("Relationships"));
    }

    #[test]
    fn snapshot_round_trip_and_validation() {
        let f = snapshot_file(&[scan(), vpn()], "Home", 1700000000000, "0.5.0", "0.5.0", 2);
        let text = f.to_json_pretty();
        let back = read_snapshot(&text).unwrap();
        assert_eq!(back.get("scans").as_arr().len(), 2);
        assert_eq!(back.get("name").as_str(), Some("Home"));
        assert!(read_snapshot("{}").unwrap_err().contains("Not a Network Administrator"));
        assert!(read_snapshot("nope").is_err());
        let newer = text.replace("\"formatVersion\": 1", "\"formatVersion\": 9");
        assert!(read_snapshot(&newer).unwrap_err().contains("newer"));
        let public = text.replace("192.168.1.30", "8.8.8.8");
        assert!(read_snapshot(&public).unwrap_err().contains("outside private"));
    }

    #[test]
    fn details_rows() {
        let m = build(&[scan()], 2);
        let d = details(&m, "wlan0|192.168.1.0/24/192.168.1.30").unwrap();
        let rows = d.get("rows").to_json();
        assert!(rows.contains("00:1a:2b:3c:4d:5e"));
        assert!(rows.contains("NetBIOS node status"));
        assert!(rows.contains(r#""label":"Manufacturer","value":"Unknown""#));
        let rels = d.get("relationships").as_arr();
        assert!(rels.iter().any(|r| r.get("kind").as_str() == Some("verified")));
        assert!(rels.iter().any(|r| r.get("kind").as_str() == Some("inferred")));
        assert!(details(&m, "nope").is_none());
    }
}
