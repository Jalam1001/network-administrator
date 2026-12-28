//! The Network Discovery engine. It decides what to probe, in which order,
//! with which packets, and what every answer means. It does no I/O: it hands
//! the host a list of actions (probe this address, send these datagrams and
//! collect answers, read the neighbor table) and is fed the raw results.
//! The Android app and the local agent run the same engine through WASM.
//!
//! The behaviour matches the v0.3.0 Kotlin engine (DiscoveryEngine.kt):
//! probes, phases, notes, names, MAC sources and the refresh merge.

use std::collections::{BTreeMap, HashMap, VecDeque};

use crate::ipv4::{self, Ipv4Range};
use crate::json::{obj, strs, Value};
use crate::wire;

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Mode {
    Idle,
    Scan,
    Refresh,
}

impl Mode {
    fn key(self) -> &'static str {
        match self {
            Mode::Idle => "idle",
            Mode::Scan => "scan",
            Mode::Refresh => "refresh",
        }
    }
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Phase {
    Idle,
    Probing,
    Names,
    Neighbors,
    Complete,
    Cancelled,
    Failed,
}

impl Phase {
    fn key(self) -> &'static str {
        match self {
            Phase::Idle => "idle",
            Phase::Probing => "probing",
            Phase::Names => "names",
            Phase::Neighbors => "neighbors",
            Phase::Complete => "complete",
            Phase::Cancelled => "cancelled",
            Phase::Failed => "failed",
        }
    }
}

pub const REACHABLE: &str = "reachable";
pub const MDNS_ONLY: &str = "mdns_only";
pub const NOT_RESPONDING: &str = "not_responding";

#[derive(Clone, Debug)]
pub struct Options {
    pub threads: usize,
    pub icmp: bool,
    pub icmp_timeout_ms: u32,
    pub tcp_ports: Vec<u32>,
    pub tcp_timeout_ms: u32,
    pub name_timeout_ms: u32,
    pub mdns: bool,
    pub mdns_group: String,
    pub mdns_port: u32,
    pub mdns_listen_ms: u32,
    pub netbios: bool,
    pub netbios_port: u32,
    pub reverse_dns: bool,
    pub dns_port: u32,
    pub neighbors: bool,
}

impl Default for Options {
    fn default() -> Self {
        Options {
            threads: 64,
            icmp: true,
            icmp_timeout_ms: 500,
            tcp_ports: vec![80, 443, 22, 445, 62078, 8080],
            tcp_timeout_ms: 250,
            name_timeout_ms: 800,
            mdns: true,
            mdns_group: "224.0.0.251".into(),
            mdns_port: 5353,
            mdns_listen_ms: 2500,
            netbios: true,
            netbios_port: 137,
            reverse_dns: true,
            dns_port: 53,
            neighbors: true,
        }
    }
}

impl Options {
    /// Overrides from JSON (tests and the agent's command line use these).
    pub fn apply(&mut self, v: &Value) {
        let u = |k: &str| v.get(k).as_u32();
        if let Some(x) = u("threads") {
            self.threads = (x as usize).clamp(1, 256);
        }
        if let Some(x) = v.get("icmp").as_bool() {
            self.icmp = x;
        }
        if let Some(x) = u("icmpTimeoutMs") {
            self.icmp_timeout_ms = x.clamp(50, 10_000);
        }
        if let Value::Arr(a) = v.get("tcpPorts") {
            self.tcp_ports = a.iter().filter_map(|p| p.as_u32()).filter(|p| (1..=65535).contains(p)).take(16).collect();
        }
        if let Some(x) = u("tcpTimeoutMs") {
            self.tcp_timeout_ms = x.clamp(20, 10_000);
        }
        if let Some(x) = u("nameTimeoutMs") {
            self.name_timeout_ms = x.clamp(50, 10_000);
        }
        if let Some(x) = v.get("mdns").as_bool() {
            self.mdns = x;
        }
        if let Some(x) = v.get("mdnsGroup").opt_str() {
            self.mdns_group = x;
        }
        if let Some(x) = u("mdnsPort") {
            self.mdns_port = x;
        }
        if let Some(x) = u("mdnsListenMs") {
            self.mdns_listen_ms = x.clamp(50, 30_000);
        }
        if let Some(x) = v.get("netbios").as_bool() {
            self.netbios = x;
        }
        if let Some(x) = u("netbiosPort") {
            self.netbios_port = x;
        }
        if let Some(x) = v.get("reverseDns").as_bool() {
            self.reverse_dns = x;
        }
        if let Some(x) = u("dnsPort") {
            self.dns_port = x;
        }
        if let Some(x) = v.get("neighbors").as_bool() {
            self.neighbors = x;
        }
    }
}

#[derive(Clone, Debug, Default)]
pub struct Device {
    pub ip: u32,
    pub reachability: Option<String>,
    pub method: Option<String>,
    pub rtt_ms: Option<u32>,
    pub names: Vec<(String, String)>,
    pub mac: Option<String>,
    pub mac_source: Option<String>,
    pub manufacturer_note: Option<String>,
    pub services: Vec<String>,
    pub is_gateway: bool,
    pub is_self: bool,
    pub last_seen: i64,
}

impl Device {
    fn new(ip: u32) -> Self {
        Device { ip, ..Default::default() }
    }

    pub fn add_name(&mut self, name: Option<&str>, source: &str) {
        let Some(n) = name else { return };
        let n = n.trim_end_matches('.');
        if n.is_empty() || n == ipv4::format(self.ip) {
            return; // an echo of the address is not a name
        }
        if self.names.iter().any(|(x, _)| x.eq_ignore_ascii_case(n)) {
            return;
        }
        self.names.push((n.to_string(), source.to_string()));
    }

    pub fn set_mac(&mut self, value: Option<&str>, source: &str) {
        let Some(v) = value else { return };
        if self.mac.is_some() {
            return;
        }
        self.mac = Some(v.to_ascii_lowercase());
        self.mac_source = Some(source.to_string());
        self.manufacturer_note = Some(if wire::mac_is_local(v) {
            "Locally administered (often randomized) address; no manufacturer is registered for it".into()
        } else {
            "No openly licensed vendor (OUI) database is bundled in this version".into()
        });
    }

    fn add_service(&mut self, s: &str) {
        let s = s.strip_suffix(".local").unwrap_or(s);
        if !s.is_empty() && !self.services.iter().any(|x| x == s) {
            self.services.push(s.to_string());
        }
    }

    pub fn to_value(&self, interface: Option<&str>) -> Value {
        let (hostname, hsrc) = match self.names.first() {
            Some((n, s)) => (Some(n.clone()), Some(s.clone())),
            None => (None, None),
        };
        obj(vec![
            ("ip", ipv4::format(self.ip).into()),
            ("reachability", self.reachability.clone().into()),
            ("method", self.method.clone().into()),
            ("rttMs", self.rtt_ms.into()),
            ("hostname", hostname.into()),
            ("hostnameSource", hsrc.into()),
            ("names", Value::Arr(self.names.iter().map(|(n, s)| obj(vec![("name", n.into()), ("source", s.into())])).collect())),
            ("mac", self.mac.clone().into()),
            ("macSource", self.mac_source.clone().into()),
            ("manufacturer", Value::Null), // no openly licensed OUI database is bundled
            ("manufacturerNote", self.manufacturer_note.clone().into()),
            ("services", strs(&self.services)),
            ("isGateway", self.is_gateway.into()),
            ("isSelf", self.is_self.into()),
            ("lastSeen", self.last_seen.into()),
            ("interface", interface.map(str::to_string).into()),
        ])
    }

    /// Read a device saved by v0.3.0 or v0.4.0 (same keys).
    pub fn from_value(v: &Value) -> Option<Device> {
        let ip = v.get("ip").as_str().and_then(ipv4::parse_ipv4)?;
        let mut d = Device::new(ip);
        d.reachability = v.get("reachability").opt_str().filter(|r| [REACHABLE, MDNS_ONLY, NOT_RESPONDING].contains(&r.as_str()));
        d.method = v.get("method").opt_str();
        d.rtt_ms = v.get("rttMs").as_u32();
        for n in v.get("names").as_arr() {
            if let (Some(name), Some(src)) = (n.get("name").opt_str(), n.get("source").opt_str()) {
                d.names.push((name, src));
            }
        }
        if d.names.is_empty() {
            if let Some(h) = v.get("hostname").opt_str() {
                d.names.push((h, v.get("hostnameSource").opt_str().unwrap_or_else(|| "Saved".into())));
            }
        }
        d.mac = v.get("mac").opt_str();
        d.mac_source = v.get("macSource").opt_str();
        d.manufacturer_note = v.get("manufacturerNote").opt_str();
        d.services = v.get("services").as_arr().iter().filter_map(|s| s.opt_str()).collect();
        d.is_gateway = v.get("isGateway").truthy();
        d.is_self = v.get("isSelf").truthy();
        d.last_seen = v.get("lastSeen").as_i64().unwrap_or(0);
        Some(d)
    }
}

#[derive(Clone, Debug)]
enum Pending {
    Reach(u32),
    MdnsEnum,
    MdnsReverse,
    Netbios(HashMap<u32, u16>),
    Dns(HashMap<u16, u32>, Vec<u32>),
    Neighbors,
}

#[derive(Default)]
pub struct Engine {
    pub scan_id: u32,
    mode: Option<Mode>,
    running: bool,
    cancelled: bool,
    phase: Option<Phase>,
    range_text: Option<String>,
    range: Option<Ipv4Range>,
    total: u32,
    probed: u32,
    started_at: i64,
    finished_at: i64,
    error: Option<String>,
    platform: Option<String>,
    icmp_label: String,
    network: Value,
    self_ip: Option<u32>,
    gateway: Option<u32>,
    dns: Vec<u32>,
    self_mac: Option<String>,
    interface: Option<String>,
    devices: BTreeMap<u32, Device>,
    notes: Vec<String>,
    queue: VecDeque<u32>,
    reach_in_flight: usize,
    pending: HashMap<u32, Pending>,
    next_action: u32,
    names_started: bool,
    neighbors_started: bool,
    mdns_responses: u32,
    mdns_responders: Vec<u32>,
    opt: Options,
}

impl Engine {
    pub fn new() -> Self {
        Engine { network: Value::Null, ..Default::default() }
    }

    fn mode(&self) -> Mode {
        self.mode.unwrap_or(Mode::Idle)
    }
    fn phase(&self) -> Phase {
        self.phase.unwrap_or(Phase::Idle)
    }
    pub fn running(&self) -> bool {
        self.running
    }

    fn set_network(&mut self, net: &Value, host: &Value) {
        self.network = net.clone();
        self.self_ip = net.get("ipv4").as_str().and_then(ipv4::parse_ipv4);
        self.gateway = net.get("gateway").as_str().and_then(ipv4::parse_ipv4);
        self.dns = net.get("dns").as_arr().iter().filter_map(|d| d.as_str().and_then(ipv4::parse_ipv4)).take(2).collect();
        self.self_mac = net.get("selfMac").opt_str();
        self.interface = net.get("interface").opt_str();
        self.platform = host.get("platform").opt_str();
        self.icmp_label = match host.get("icmp").as_str() {
            Some("isReachable") => "InetAddress.isReachable".into(),
            Some("ping") => "the system ping command".into(),
            _ => String::new(),
        };
        if self.icmp_label.is_empty() {
            self.opt.icmp = false;
        }
    }

    fn begin(&mut self, mode: Mode, range: Option<String>, count: u32, now: i64) {
        self.scan_id += 1;
        self.running = true;
        self.cancelled = false;
        self.mode = Some(mode);
        self.phase = Some(Phase::Probing);
        self.range_text = range;
        self.total = count;
        self.probed = 0;
        self.started_at = now;
        self.finished_at = 0;
        self.error = None;
        self.notes.clear();
        self.queue.clear();
        self.reach_in_flight = 0;
        self.pending.clear();
        self.names_started = false;
        self.neighbors_started = false;
        self.mdns_responses = 0;
        self.mdns_responders.clear();
    }

    fn probe_note(&mut self) {
        let ports = self.opt.tcp_ports.iter().map(|p| p.to_string()).collect::<Vec<_>>().join(", ");
        let icmp = if self.opt.icmp {
            format!("{} ({} ms), then ", self.icmp_label, self.opt.icmp_timeout_ms)
        } else {
            String::new()
        };
        self.notes.push(format!(
            "Probe: {icmp}TCP connect to ports [{ports}] ({} ms each); a refused connection counts as up",
            self.opt.tcp_timeout_ms
        ));
        if !self.opt.icmp && self.icmp_label.is_empty() {
            self.notes.push("ICMP echo is not available on this host, so only TCP probes were used".into());
        }
    }

    /// Start a full scan of a range. Errors are v0.3.0 codes ("syntax", "busy", ...).
    pub fn start(&mut self, input: &Value, now: i64) -> Result<Vec<Value>, String> {
        if self.running {
            return Err("busy".into());
        }
        let text = input.get("range").str_or("");
        let r = ipv4::parse_range(text).map_err(|e| e.name().to_string())?;
        self.opt = Options::default();
        self.opt.apply(input.get("options"));
        self.set_network(input.get("network"), input.get("host"));
        let mut order: Vec<u32> = (r.first..=r.last).collect();
        // Probe the gateway and this device first so they appear early.
        for first in [self.gateway, self.self_ip] {
            if let Some(a) = first {
                if let Some(i) = order.iter().position(|x| *x == a) {
                    order.remove(i);
                    order.insert(0, a);
                }
            }
        }
        self.begin(Mode::Scan, Some(format!("{}", text.trim())), r.count(), now);
        self.range = Some(r);
        self.devices.clear();
        self.queue = order.into();
        self.probe_note();
        let mut actions = Vec::new();
        if self.opt.mdns {
            if let Some(q) = wire::ptr_query(0, "_services._dns-sd._udp.local", false, false) {
                let id = self.add_pending(Pending::MdnsEnum);
                actions.push(udp_action(id, "mdns-services", vec![(self.opt.mdns_group.clone(), self.opt.mdns_port, q)], self.opt.mdns_listen_ms, true));
            }
        }
        actions.extend(self.fill(now));
        Ok(actions)
    }

    /// Re-probe the listed devices, keeping their names, MAC and services.
    pub fn refresh(&mut self, input: &Value, now: i64) -> Result<Vec<Value>, String> {
        if self.running {
            return Err("busy".into());
        }
        let listed: Vec<Device> = input.get("devices").as_arr().iter().filter_map(Device::from_value).collect();
        if input.get("devices").as_arr().len() != listed.len() {
            return Err("syntax".into());
        }
        if listed.iter().any(|d| !ipv4::is_local(d.ip)) {
            return Err("public".into());
        }
        if listed.is_empty() {
            return Err("empty".into());
        }
        if listed.len() > ipv4::MAX_SCAN_ADDRESSES as usize {
            return Err("too_large".into());
        }
        self.opt = Options::default();
        self.opt.apply(input.get("options"));
        self.set_network(input.get("network"), input.get("host"));
        let range = input.get("range").opt_str();
        self.begin(Mode::Refresh, range.clone(), listed.len() as u32, now);
        self.range = range.as_deref().and_then(|t| ipv4::parse_range(t).ok());
        self.devices.clear();
        for d in &listed {
            self.devices.insert(d.ip, d.clone());
            self.queue.push_back(d.ip);
        }
        self.notes.push(format!("Refresh: re-probed {} listed devices with the same probe methods", listed.len()));
        Ok(self.fill(now))
    }

    /// Stop the running scan at once. Answers still in flight are ignored.
    /// Returns the ids of actions the host may cancel.
    pub fn stop(&mut self, now: i64) -> Vec<u32> {
        if !self.running {
            return Vec::new();
        }
        let ids: Vec<u32> = self.pending.keys().copied().collect();
        self.cancelled = true;
        self.finish(Phase::Cancelled, now);
        ids
    }

    fn add_pending(&mut self, p: Pending) -> u32 {
        self.next_action += 1;
        let id = self.next_action;
        self.pending.insert(id, p);
        id
    }

    /// Hand out more probes up to the concurrency limit, and move to the next
    /// phase when the current one has nothing left.
    fn fill(&mut self, now: i64) -> Vec<Value> {
        let mut out = Vec::new();
        if !self.running {
            return out;
        }
        while self.phase() == Phase::Probing && self.reach_in_flight < self.opt.threads {
            let Some(ip) = self.queue.pop_front() else { break };
            self.reach_in_flight += 1;
            let id = self.add_pending(Pending::Reach(ip));
            out.push(self.reach_action(id, ip));
        }
        if self.phase() == Phase::Probing && self.queue.is_empty() && self.reach_in_flight == 0 {
            if self.mode() == Mode::Refresh {
                self.finish(Phase::Complete, now);
                return out;
            }
            let answered = self.live().len() as u32;
            if self.total >= 16 && answered * 10 >= self.total * 9 {
                self.notes.push(format!(
                    "Warning: {answered} of {} addresses answered. A firewall, VPN or proxy may be answering for absent hosts; check these results.",
                    self.total
                ));
            }
            self.phase = Some(Phase::Names);
            out.extend(self.start_names());
        }
        if self.phase() == Phase::Names && !self.names_pending() {
            self.phase = Some(Phase::Neighbors);
            if self.opt.neighbors {
                let id = self.add_pending(Pending::Neighbors);
                self.neighbors_started = true;
                out.push(obj(vec![("id", id.into()), ("kind", "neighbors".into())]));
            }
        }
        if self.phase() == Phase::Neighbors && !self.pending.values().any(|p| matches!(p, Pending::Neighbors)) {
            if self.pending.values().any(|p| matches!(p, Pending::MdnsEnum)) {
                return out; // the service enumeration listener is still collecting
            }
            if self.opt.mdns {
                self.notes.push(format!("mDNS: {} responses from {} hosts", self.mdns_responses, self.mdns_responders.len()));
            }
            self.finish(Phase::Complete, now);
        }
        out
    }

    fn names_pending(&self) -> bool {
        self.pending.values().any(|p| matches!(p, Pending::MdnsReverse | Pending::Netbios(_) | Pending::Dns(..)))
    }

    fn reach_action(&self, id: u32, ip: u32) -> Value {
        let mut steps = Vec::new();
        if self.opt.icmp {
            steps.push(obj(vec![("icmp", true.into()), ("timeoutMs", self.opt.icmp_timeout_ms.into())]));
        }
        for p in &self.opt.tcp_ports {
            steps.push(obj(vec![("tcp", (*p).into()), ("timeoutMs", self.opt.tcp_timeout_ms.into())]));
        }
        obj(vec![("id", id.into()), ("kind", "reach".into()), ("ip", ipv4::format(ip).into()), ("steps", Value::Arr(steps))])
    }

    fn live(&self) -> Vec<u32> {
        self.devices.values().filter(|d| d.reachability.as_deref() != Some(NOT_RESPONDING)).map(|d| d.ip).collect()
    }

    fn start_names(&mut self) -> Vec<Value> {
        self.names_started = true;
        let alive = self.live();
        let mut out = Vec::new();
        if alive.is_empty() {
            return out;
        }
        let listen = self.opt.name_timeout_ms;
        if self.opt.mdns {
            let sends: Vec<_> = alive
                .iter()
                .filter_map(|&ip| wire::ptr_query((ip & 0xffff) as u16, &wire::reverse_name(ip), false, false).map(|q| (ipv4::format(ip), self.opt.mdns_port, q)))
                .collect();
            let id = self.add_pending(Pending::MdnsReverse);
            out.push(udp_action(id, "mdns-reverse", sends, self.opt.mdns_listen_ms, false));
        }
        if self.opt.netbios {
            let mut ids = HashMap::new();
            let mut sends = Vec::new();
            for &ip in &alive {
                let qid = 0x4e00 | (ip & 0xff) as u16;
                ids.insert(ip, qid);
                sends.push((ipv4::format(ip), self.opt.netbios_port, wire::netbios_request(qid)));
            }
            let id = self.add_pending(Pending::Netbios(ids));
            out.push(udp_action(id, "netbios", sends, listen.max(1000), false));
        }
        if self.opt.reverse_dns && !self.dns.is_empty() {
            let mut ids = HashMap::new();
            let mut sends = Vec::new();
            for (i, &ip) in alive.iter().enumerate() {
                let qid = (0x1000 + i) as u16;
                ids.insert(qid, ip);
                if let Some(q) = wire::ptr_query(qid, &wire::reverse_name(ip), false, true) {
                    for &server in &self.dns {
                        sends.push((ipv4::format(server), self.opt.dns_port, q.clone()));
                    }
                }
            }
            let servers = self.dns.clone();
            let id = self.add_pending(Pending::Dns(ids, servers));
            out.push(udp_action(id, "dns-ptr", sends, listen.max(1500), false));
        } else if self.opt.reverse_dns {
            self.notes.push("Reverse DNS: no IPv4 DNS server is reported for this network".into());
        }
        out
    }

    /// Feed one host result. Returns the next actions to run.
    pub fn feed(&mut self, r: &Value, now: i64) -> Vec<Value> {
        let Some(id) = r.get("id").as_u32() else { return Vec::new() };
        let Some(p) = self.pending.remove(&id) else { return Vec::new() }; // stale or unknown
        if !self.running {
            return Vec::new();
        }
        match p {
            Pending::Reach(ip) => self.on_reach(ip, r, now),
            Pending::MdnsEnum => {
                if r.get("ok").truthy() {
                    self.notes.push(format!("mDNS: sent DNS-SD service enumeration to {}:{}", self.opt.mdns_group, self.opt.mdns_port));
                } else {
                    self.notes.push(format!("mDNS: multicast query failed ({})", short(r.get("error").str_or("no answer from host"))));
                }
                self.on_mdns(r, now);
            }
            Pending::MdnsReverse => self.on_mdns(r, now),
            Pending::Netbios(ids) => self.on_netbios(&ids, r),
            Pending::Dns(ids, servers) => self.on_dns(&ids, &servers, r),
            Pending::Neighbors => self.on_neighbors(r),
        }
        self.fill(now)
    }

    fn on_reach(&mut self, ip: u32, r: &Value, now: i64) {
        self.reach_in_flight = self.reach_in_flight.saturating_sub(1);
        self.probed = (self.probed + 1).min(self.total);
        let refresh = self.mode() == Mode::Refresh;
        if r.get("ok").truthy() {
            let step = r.get("step").as_u32().unwrap_or(0) as usize;
            let tcp_index = if self.opt.icmp { step.checked_sub(1) } else { Some(step) };
            let method = match (self.opt.icmp && step == 0, tcp_index.and_then(|i| self.opt.tcp_ports.get(i))) {
                (true, _) => {
                    if r.get("detail").as_str() == Some("ping") {
                        "ICMP echo (system ping command)".to_string()
                    } else {
                        "isReachable (ICMP echo, or TCP port 7 fallback)".to_string()
                    }
                }
                (false, Some(port)) => {
                    if r.get("detail").as_str() == Some("refused") {
                        format!("TCP port {port} refused (host is up)")
                    } else {
                        format!("TCP port {port} open")
                    }
                }
                (false, None) => "Answered a probe".to_string(),
            };
            let d = self.devices.entry(ip).or_insert_with(|| Device::new(ip));
            d.reachability = Some(REACHABLE.into());
            d.method = Some(method);
            d.rtt_ms = r.get("rttMs").as_f64().map(|x| x.max(0.0).round() as u32);
            d.last_seen = now;
        } else if refresh {
            let d = self.devices.entry(ip).or_insert_with(|| Device::new(ip));
            d.reachability = Some(NOT_RESPONDING.into());
            d.method = Some("No answer to any probe during refresh".into());
            d.rtt_ms = None;
        }
    }

    fn packets<'a>(&self, r: &'a Value) -> Vec<(u32, Vec<u8>)> {
        r.get("packets")
            .as_arr()
            .iter()
            .filter_map(|p| {
                let ip = p.get("ip").as_str().and_then(ipv4::parse_ipv4)?;
                let data = wire::b64_decode(p.get("data").as_str()?)?;
                Some((ip, data))
            })
            .collect()
    }

    fn on_mdns(&mut self, r: &Value, now: i64) {
        let Some(range) = self.range else { return };
        for (ip, data) in self.packets(r) {
            if !range.contains(ip) {
                continue; // never record anything outside the range
            }
            let rs = wire::parse(&data);
            if rs.is_empty() {
                continue;
            }
            self.mdns_responses += 1;
            if !self.mdns_responders.contains(&ip) {
                self.mdns_responders.push(ip);
            }
            let reverse = wire::reverse_name(ip);
            let ip_text = ipv4::format(ip);
            let d = self.devices.entry(ip).or_insert_with(|| Device::new(ip));
            if d.reachability.is_none() {
                d.reachability = Some(MDNS_ONLY.into());
                d.method = Some("Answered mDNS only".into());
                d.last_seen = now;
            }
            for rec in rs {
                if rec.rtype == wire::TYPE_PTR && rec.name.eq_ignore_ascii_case(&reverse) {
                    d.add_name(rec.data.as_deref(), "mDNS");
                } else if rec.rtype == wire::TYPE_A && rec.data.as_deref() == Some(ip_text.as_str()) {
                    d.add_name(Some(&rec.name), "mDNS");
                } else if rec.rtype == wire::TYPE_PTR && rec.name.starts_with("_services._dns-sd") {
                    if let Some(s) = rec.data.as_deref() {
                        d.add_service(s);
                    }
                }
            }
        }
    }

    fn on_netbios(&mut self, ids: &HashMap<u32, u16>, r: &Value) {
        for (ip, data) in self.packets(r) {
            let Some(&qid) = ids.get(&ip) else { continue }; // answer from an address we did not ask
            if wire::id(&data) != Some(qid) {
                continue;
            }
            if let Some(st) = wire::netbios_parse(&data) {
                if let Some(d) = self.devices.get_mut(&ip) {
                    d.add_name(st.name.as_deref(), "NetBIOS");
                    d.set_mac(st.mac.as_deref(), "NetBIOS node status");
                }
            }
        }
    }

    fn on_dns(&mut self, ids: &HashMap<u16, u32>, servers: &[u32], r: &Value) {
        let mut answered = 0;
        for (from, data) in self.packets(r) {
            if !servers.contains(&from) || !wire::is_response(&data) {
                continue;
            }
            let Some(&ip) = wire::id(&data).and_then(|q| ids.get(&q)) else { continue };
            let reverse = wire::reverse_name(ip);
            let names: Vec<String> = wire::parse(&data)
                .into_iter()
                .filter(|rec| rec.rtype == wire::TYPE_PTR && rec.name.eq_ignore_ascii_case(&reverse))
                .filter_map(|rec| rec.data)
                .collect();
            if let Some(d) = self.devices.get_mut(&ip) {
                for n in &names {
                    d.add_name(Some(n), "Reverse DNS");
                }
                if !names.is_empty() {
                    answered += 1;
                }
            }
        }
        let list = servers.iter().map(|s| ipv4::format(*s)).collect::<Vec<_>>().join(", ");
        if r.get("ok").truthy() {
            self.notes.push(format!("Reverse DNS: PTR queries to {list} (UDP {}); names for {answered} devices", self.opt.dns_port));
        } else {
            self.notes.push(format!("Reverse DNS: queries to {list} failed ({})", short(r.get("error").str_or("no answer from host"))));
        }
    }

    fn on_neighbors(&mut self, r: &Value) {
        let mut macs: HashMap<u32, String> = HashMap::new();
        let mut status: Vec<String> = Vec::new();
        for src in r.get("sources").as_arr() {
            let name = src.get("name").str_or("?");
            if !src.get("ok").truthy() {
                let err = short(src.get("error").str_or("failed"));
                status.push(if name == "/proc/net/arp" { format!("/proc/net/arp not readable ({err})") } else { format!("{name} failed ({err})") });
                continue;
            }
            let text = src.get("text").str_or("");
            let entries = match name {
                "/proc/net/arp" => wire::parse_proc_arp(text),
                "ip neigh" => wire::parse_ip_neigh(text),
                _ => wire::parse_arp_a(text),
            };
            status.push(format!("{name} read, {} entries", entries.len()));
            for (ip, mac) in entries {
                macs.entry(ip).or_insert(mac);
            }
        }
        if status.is_empty() {
            status.push(short(r.get("error").str_or("not available on this host")));
        }
        let mut hits = 0;
        for ip in self.live() {
            if let Some(mac) = macs.get(&ip) {
                if let Some(d) = self.devices.get_mut(&ip) {
                    d.set_mac(Some(mac), "Neighbor table");
                    hits += 1;
                }
            }
        }
        self.notes.push(format!("Neighbor table: {}; matched {hits} devices", status.join("; ")));
    }

    fn mark_roles(&mut self) {
        for d in self.devices.values_mut() {
            d.is_gateway = self.gateway == Some(d.ip);
            d.is_self = self.self_ip == Some(d.ip);
            if d.is_self && d.mac.is_none() {
                if let Some(m) = self.self_mac.clone() {
                    d.set_mac(Some(&m), "This device");
                }
            }
        }
    }

    fn finish(&mut self, phase: Phase, now: i64) {
        // Also after Stop, so the gateway and this device stay marked in a partial result.
        self.mark_roles();
        self.running = false;
        self.phase = Some(phase);
        self.finished_at = now;
        self.pending.clear();
        self.queue.clear();
        self.reach_in_flight = 0;
    }

    pub fn snapshot(&self, now: i64) -> Value {
        let end = if self.finished_at != 0 { self.finished_at } else if self.started_at == 0 { 0 } else { now };
        let iface = self.interface.as_deref();
        let devices: Vec<Value> = self.devices.values().map(|d| d.to_value(iface)).collect();
        let found = self.devices.values().filter(|d| d.reachability.as_deref() != Some(NOT_RESPONDING)).count();
        obj(vec![
            ("scanId", self.scan_id.into()),
            ("mode", self.mode().key().into()),
            ("running", self.running.into()),
            ("cancelled", self.cancelled.into()),
            ("phase", self.phase().key().into()),
            ("range", self.range_text.clone().into()),
            ("total", self.total.into()),
            ("probed", self.probed.min(self.total).into()),
            ("found", found.into()),
            ("startedAt", self.started_at.into()),
            ("finishedAt", if self.finished_at == 0 { Value::Null } else { self.finished_at.into() }),
            ("elapsedMs", (if self.started_at == 0 { 0 } else { end - self.started_at }).into()),
            ("error", self.error.clone().into()),
            ("platform", self.platform.clone().into()),
            ("network", self.network.clone()),
            ("methods", strs(&self.notes)),
            ("devices", Value::Arr(devices)),
            ("engine", "wasm".into()),
        ])
    }
}

fn short(s: &str) -> String {
    s.chars().take(80).collect()
}

fn udp_action(id: u32, purpose: &str, sends: Vec<(String, u32, Vec<u8>)>, listen_ms: u32, multicast: bool) -> Value {
    obj(vec![
        ("id", id.into()),
        ("kind", "udp".into()),
        ("purpose", purpose.into()),
        ("multicast", multicast.into()),
        ("listenMs", listen_ms.into()),
        (
            "sends",
            Value::Arr(
                sends
                    .into_iter()
                    .map(|(ip, port, data)| obj(vec![("ip", ip.into()), ("port", port.into()), ("data", wire::b64_encode(&data).into())]))
                    .collect(),
            ),
        ),
    ])
}

/// Turn a result saved by v0.3.0 (SQLite rows read by the Android host, keys
/// as in ResultStore) into a v0.4.0 saved scan. Fields are copied as they
/// were; nothing is added except the network record when one is given.
pub fn import_v030(saved: &Value) -> Value {
    let devices: Vec<Value> = saved.get("devices").as_arr().iter().filter_map(Device::from_value).map(|d| d.to_value(None)).collect();
    let found = devices.iter().filter(|d| d.get("reachability").as_str() != Some(NOT_RESPONDING)).count();
    obj(vec![
        ("scanId", 0u32.into()),
        ("mode", "scan".into()),
        ("running", false.into()),
        ("cancelled", (saved.get("phase").as_str() == Some("cancelled")).into()),
        ("phase", saved.get("phase").opt_str().unwrap_or_else(|| "complete".into()).into()),
        ("range", saved.get("range").opt_str().into()),
        ("total", saved.get("total").as_u32().unwrap_or(0).into()),
        ("probed", saved.get("probed").as_u32().unwrap_or(0).into()),
        ("found", found.into()),
        ("startedAt", Value::Null),
        ("finishedAt", saved.get("savedAt").as_i64().into()),
        ("elapsedMs", saved.get("elapsedMs").as_i64().unwrap_or(0).into()),
        ("error", Value::Null),
        ("platform", saved.get("platform").opt_str().into()),
        ("network", saved.get("network").clone()),
        ("methods", saved.get("methods").clone()),
        ("devices", Value::Arr(devices)),
        ("engine", "v0.3.0".into()),
        ("savedAt", saved.get("savedAt").as_i64().into()),
        ("importedFrom", "v0.3.0".into()),
    ])
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::json::parse;
    use crate::wire::test_packets::*;

    fn host() -> Value {
        parse(r#"{"kind":"android","platform":"Android 15 (API 35)","icmp":"isReachable"}"#).unwrap()
    }
    fn net() -> Value {
        parse(r#"{"interface":"wlan0","ipv4":"192.168.1.5","prefixLength":24,"gateway":"192.168.1.1","dns":["192.168.1.1"],"transport":"Wi-Fi"}"#).unwrap()
    }
    fn start_input(range: &str) -> Value {
        obj(vec![("range", range.into()), ("network", net()), ("host", host())])
    }
    fn reach(id: u32, ok: bool, step: u32, detail: &str) -> Value {
        obj(vec![("id", id.into()), ("ok", ok.into()), ("step", step.into()), ("rttMs", 3.4.into()), ("detail", detail.into())])
    }
    fn udp_result(id: u32, packets: Vec<(&str, Vec<u8>)>) -> Value {
        obj(vec![
            ("id", id.into()),
            ("ok", true.into()),
            ("packets", Value::Arr(packets.into_iter().map(|(ip, d)| obj(vec![("ip", ip.into()), ("data", wire::b64_encode(&d).into())])).collect())),
        ])
    }

    /// Runs a scan to the end with a fake network: alive hosts answer at the given step.
    fn run(e: &mut Engine, alive: &[(&str, u32, &str)], neighbors: &str) -> Value {
        run_range(e, "192.168.1.0/28", alive, neighbors)
    }

    fn run_range(e: &mut Engine, range: &str, alive: &[(&str, u32, &str)], neighbors: &str) -> Value {
        let mut now = 1000;
        let mut queue: VecDeque<Value> = e.start(&start_input(range), now).unwrap().into();
        let mut guard = 0;
        while let Some(a) = queue.pop_front() {
            guard += 1;
            assert!(guard < 1000);
            now += 1;
            let id = a.get("id").as_u32().unwrap();
            let res = match a.get("kind").as_str().unwrap() {
                "reach" => {
                    let ip = a.get("ip").as_str().unwrap();
                    match alive.iter().find(|x| x.0 == ip) {
                        Some((_, step, detail)) => reach(id, true, *step, detail),
                        None => reach(id, false, 0, ""),
                    }
                }
                "udp" => match a.get("purpose").as_str().unwrap() {
                    "mdns-services" => udp_result(id, vec![
                        ("192.168.1.9", response(0, &[("_services._dns-sd._udp.local", wire::TYPE_PTR, "_ipp._tcp.local"), ("printer.local", wire::TYPE_A, "192.168.1.9")])),
                        ("10.0.0.9", response(0, &[("x.local", wire::TYPE_A, "10.0.0.9")])),
                    ]),
                    "netbios" => udp_result(id, vec![
                        ("192.168.1.3", netbios_response(0x4e03, &[("DESKTOP-ABC", 0, false)], [0, 0x1a, 0x2b, 0x3c, 0x4d, 0x5e])),
                        ("192.168.1.4", netbios_response(0x4e99, &[("WRONG-ID", 0, false)], [0, 0, 0, 0, 0, 1])),
                    ]),
                    "dns-ptr" => {
                        let sends = a.get("sends").as_arr();
                        let q = wire::b64_decode(sends[0].get("data").as_str().unwrap()).unwrap();
                        let qid = wire::id(&q).unwrap();
                        let first = sends[0].get("ip").as_str().unwrap();
                        assert_eq!(first, "192.168.1.1");
                        let name = wire::parse(&{
                            let mut m = q.clone();
                            m[2] |= 0x80;
                            m
                        });
                        assert!(name.is_empty());
                        // The router answers the first query (the first live address).
                        let mut r = response(qid, &[("1.1.168.192.in-addr.arpa", wire::TYPE_PTR, "router.lan")]);
                        r[0] = (qid >> 8) as u8;
                        r[1] = qid as u8;
                        udp_result(id, vec![("192.168.1.1", r), ("192.168.1.66", vec![0; 12])])
                    }
                    _ => udp_result(id, vec![]),
                },
                "neighbors" => parse(&format!(r#"{{"id":{id},"ok":true,"sources":[{{"name":"/proc/net/arp","ok":false,"error":"Permission denied"}},{{"name":"ip neigh","ok":true,"text":{}}}]}}"#, Value::from(neighbors).to_json())).unwrap(),
                k => panic!("unexpected action {k}"),
            };
            queue.extend(e.feed(&res, now));
        }
        e.snapshot(now)
    }

    #[test]
    fn full_scan() {
        let mut e = Engine::new();
        let s = run(&mut e, &[("192.168.1.1", 0, "isReachable"), ("192.168.1.3", 2, "refused"), ("192.168.1.5", 1, "open")], "192.168.1.1 dev wlan0 lladdr aa:bb:cc:dd:ee:01 REACHABLE\n");
        assert_eq!(s.get("phase").as_str(), Some("complete"));
        assert!(!s.get("running").truthy());
        assert_eq!(s.get("total").as_u32(), Some(14));
        assert_eq!(s.get("probed").as_u32(), Some(14));
        let devs = s.get("devices").as_arr();
        let by = |ip: &str| devs.iter().find(|d| d.get("ip").as_str() == Some(ip)).unwrap().clone();
        assert_eq!(devs.len(), 4, "{}", s.to_json());
        let gw = by("192.168.1.1");
        assert!(gw.get("isGateway").truthy());
        assert_eq!(gw.get("method").as_str(), Some("isReachable (ICMP echo, or TCP port 7 fallback)"));
        assert_eq!(gw.get("hostname").as_str(), Some("router.lan"));
        assert_eq!(gw.get("hostnameSource").as_str(), Some("Reverse DNS"));
        assert_eq!(gw.get("mac").as_str(), Some("aa:bb:cc:dd:ee:01"));
        assert_eq!(gw.get("macSource").as_str(), Some("Neighbor table"));
        assert_eq!(gw.get("rttMs").as_u32(), Some(3));
        let pc = by("192.168.1.3");
        assert_eq!(pc.get("method").as_str(), Some("TCP port 443 refused (host is up)"));
        assert_eq!(pc.get("hostname").as_str(), Some("DESKTOP-ABC"));
        assert_eq!(pc.get("mac").as_str(), Some("00:1a:2b:3c:4d:5e"));
        assert_eq!(pc.get("manufacturerNote").as_str(), Some("No openly licensed vendor (OUI) database is bundled in this version"));
        assert!(pc.get("manufacturer").is_null());
        let me = by("192.168.1.5");
        assert!(me.get("isSelf").truthy());
        assert_eq!(me.get("method").as_str(), Some("TCP port 80 open"));
        let printer = by("192.168.1.9");
        assert_eq!(printer.get("reachability").as_str(), Some(MDNS_ONLY));
        assert_eq!(printer.get("hostname").as_str(), Some("printer.local"));
        assert_eq!(printer.get("services").to_json(), r#"["_ipp._tcp"]"#);
        assert!(by("192.168.1.9").get("interface").as_str() == Some("wlan0"));
        let methods = s.get("methods").to_json();
        assert!(methods.contains("Probe: InetAddress.isReachable (500 ms), then TCP connect to ports [80, 443, 22, 445, 62078, 8080] (250 ms each)"), "{methods}");
        assert!(methods.contains("mDNS: sent DNS-SD service enumeration to 224.0.0.251:5353"));
        assert!(methods.contains("mDNS: 1 responses from 1 hosts"), "{methods}");
        assert!(methods.contains("Neighbor table: /proc/net/arp not readable (Permission denied); ip neigh read, 1 entries; matched 1 devices"), "{methods}");
        assert!(methods.contains("names for 1 devices"), "{methods}");
        assert_eq!(s.get("found").as_u32(), Some(4));
    }

    #[test]
    fn self_and_gateway_are_probed_first() {
        let mut e = Engine::new();
        let a = e.start(&start_input("192.168.1.0/24"), 0).unwrap();
        let reach: Vec<&str> = a.iter().filter(|x| x.get("kind").as_str() == Some("reach")).map(|x| x.get("ip").as_str().unwrap()).collect();
        assert_eq!(&reach[..3], &["192.168.1.5", "192.168.1.1", "192.168.1.2"]);
        assert_eq!(reach.len(), 64, "at most 64 probes at a time");
        assert_eq!(e.start(&start_input("192.168.1.0/24"), 0).unwrap_err(), "busy");
    }

    #[test]
    fn rejects_bad_ranges() {
        let mut e = Engine::new();
        assert_eq!(e.start(&start_input("8.8.8.0/24"), 0).unwrap_err(), "public");
        assert_eq!(e.start(&start_input("10.0.0.0/16"), 0).unwrap_err(), "too_large");
        assert_eq!(e.start(&start_input("nonsense"), 0).unwrap_err(), "syntax");
        assert!(!e.running());
    }

    #[test]
    fn stop_keeps_partial_results_and_ignores_late_answers() {
        let mut e = Engine::new();
        let a = e.start(&start_input("192.168.1.0/24"), 100).unwrap();
        let first = a.iter().find(|x| x.get("kind").as_str() == Some("reach")).unwrap().get("id").as_u32().unwrap();
        e.feed(&reach(first, true, 0, "isReachable"), 150);
        let cancel = e.stop(200);
        assert!(cancel.len() > 10);
        let s = e.snapshot(300);
        assert_eq!(s.get("phase").as_str(), Some("cancelled"));
        assert!(s.get("cancelled").truthy());
        assert_eq!(s.get("elapsedMs").as_i64(), Some(100));
        assert_eq!(s.get("devices").as_arr().len(), 1);
        assert!(s.get("devices").as_arr()[0].get("isSelf").truthy());
        let late = a.iter().filter(|x| x.get("kind").as_str() == Some("reach")).nth(1).unwrap().get("id").as_u32().unwrap();
        assert!(e.feed(&reach(late, true, 0, "isReachable"), 400).is_empty());
        assert_eq!(e.snapshot(400).get("devices").as_arr().len(), 1);
    }

    #[test]
    fn refresh_keeps_names_and_marks_silent_devices() {
        let mut e = Engine::new();
        let listed = parse(r#"[
          {"ip":"192.168.1.3","reachability":"reachable","method":"TCP port 80 open","rttMs":4,"names":[{"name":"nas","source":"mDNS"}],"mac":"00:11:22:33:44:55","macSource":"NetBIOS node status","services":["_smb._tcp"]},
          {"ip":"192.168.1.4","reachability":"reachable","method":"TCP port 80 open","rttMs":9,"hostname":"tv","hostnameSource":"mDNS"}
        ]"#).unwrap();
        let input = obj(vec![("devices", listed), ("network", net()), ("host", host()), ("range", "192.168.1.0/24".into())]);
        let a = e.refresh(&input, 10).unwrap();
        assert_eq!(a.len(), 2);
        e.feed(&reach(a[0].get("id").as_u32().unwrap(), true, 0, "isReachable"), 20);
        e.feed(&reach(a[1].get("id").as_u32().unwrap(), false, 0, ""), 30);
        let s = e.snapshot(30);
        assert_eq!(s.get("mode").as_str(), Some("refresh"));
        assert_eq!(s.get("phase").as_str(), Some("complete"));
        let d = s.get("devices").as_arr();
        assert_eq!(d[0].get("hostname").as_str(), Some("nas"));
        assert_eq!(d[0].get("mac").as_str(), Some("00:11:22:33:44:55"));
        assert_eq!(d[0].get("method").as_str(), Some("isReachable (ICMP echo, or TCP port 7 fallback)"));
        assert_eq!(d[1].get("reachability").as_str(), Some(NOT_RESPONDING));
        assert_eq!(d[1].get("method").as_str(), Some("No answer to any probe during refresh"));
        assert_eq!(d[1].get("hostname").as_str(), Some("tv"));
        assert_eq!(s.get("found").as_u32(), Some(1));
        let empty = obj(vec![("devices", Value::Arr(vec![])), ("network", net()), ("host", host())]);
        assert_eq!(e.refresh(&empty, 40).unwrap_err(), "empty");
        let public = obj(vec![("devices", parse(r#"[{"ip":"8.8.8.8"}]"#).unwrap()), ("network", net()), ("host", host())]);
        assert_eq!(e.refresh(&public, 40).unwrap_err(), "public");
    }

    #[test]
    fn warns_when_nearly_everything_answers() {
        let mut e = Engine::new();
        let alive: Vec<(String, u32, &str)> = (1..=29).map(|i| (format!("192.168.1.{i}"), 1, "open")).collect();
        let alive_ref: Vec<(&str, u32, &str)> = alive.iter().map(|(a, b, c)| (a.as_str(), *b, *c)).collect();
        let s = run_range(&mut e, "192.168.1.0/27", &alive_ref, "");
        let m = s.get("methods").to_json();
        assert!(m.contains("Warning: 29 of 30 addresses answered"), "{m}");
        let mut quiet = Engine::new();
        let few = run_range(&mut quiet, "192.168.1.0/27", &alive_ref[..3], "");
        assert!(!few.get("methods").to_json().contains("Warning"));
    }

    #[test]
    fn without_icmp_only_tcp_steps() {
        let mut e = Engine::new();
        let mut input = start_input("192.168.1.7");
        input.set("host", parse(r#"{"kind":"browser"}"#).unwrap());
        let a = e.start(&input, 0).unwrap();
        let r = a.iter().find(|x| x.get("kind").as_str() == Some("reach")).unwrap();
        assert_eq!(r.get("steps").as_arr().len(), 6);
        assert!(r.get("steps").as_arr()[0].get("icmp").is_null());
        let next = e.feed(&reach(r.get("id").as_u32().unwrap(), true, 0, "refused"), 5);
        assert!(!next.is_empty());
        assert_eq!(e.snapshot(5).get("devices").as_arr()[0].get("method").as_str(), Some("TCP port 80 refused (host is up)"));
        assert!(e.snapshot(5).get("methods").to_json().contains("ICMP echo is not available"));
    }

    #[test]
    fn imports_v030_result() {
        let saved = parse(r#"{"savedAt":1765500000000,"range":"10.0.2.0/24","phase":"complete","elapsedMs":18000,"total":254,"probed":254,"found":2,"platform":"Android 15 (API 35)","methods":["Probe: x"],
          "devices":[{"ip":"10.0.2.2","reachability":"reachable","method":"TCP port 80 open","rttMs":2,"hostname":null,"names":[],"isGateway":true,"isSelf":false,"lastSeen":1},
                     {"ip":"10.0.2.16","reachability":"reachable","names":[{"name":"Android.local","source":"mDNS"}],"isSelf":true}]}"#).unwrap();
        let s = import_v030(&saved);
        assert_eq!(s.get("importedFrom").as_str(), Some("v0.3.0"));
        assert_eq!(s.get("devices").as_arr().len(), 2);
        assert_eq!(s.get("devices").as_arr()[1].get("hostname").as_str(), Some("Android.local"));
        assert_eq!(s.get("found").as_u32(), Some(2));
        assert_eq!(s.get("savedAt").as_i64(), Some(1765500000000));
    }
}
