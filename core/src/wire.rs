//! Wire formats used by Network Discovery, ported from the v0.3.0 Java
//! classes (DnsWire, NetBios, NeighborTable) so every platform builds and
//! reads packets with the same code. The hosts only send and receive bytes.

use crate::ipv4;

pub const TYPE_A: u16 = 1;
pub const TYPE_PTR: u16 = 12;
pub const TYPE_TXT: u16 = 16;
pub const TYPE_SRV: u16 = 33;
/// IPv6 address record (Service Monitoring DNS checks, v0.9.0).
pub const TYPE_AAAA: u16 = 28;

#[derive(Debug, Clone, PartialEq)]
pub struct Record {
    pub name: String,
    pub rtype: u16,
    /// PTR/SRV target name, dotted IPv4 for A, None otherwise.
    pub data: Option<String>,
}

/// in-addr.arpa name for an address: 4.3.2.1.in-addr.arpa for 1.2.3.4.
pub fn reverse_name(a: u32) -> String {
    format!("{}.{}.{}.{}.in-addr.arpa", a & 255, (a >> 8) & 255, (a >> 16) & 255, a >> 24)
}

fn u16be(out: &mut Vec<u8>, v: u16) {
    out.extend_from_slice(&v.to_be_bytes());
}

/// A query with one PTR question. `unicast_response` sets the mDNS QU bit.
/// `recursion` sets RD, which a normal DNS server needs; mDNS leaves it off.
pub fn ptr_query(id: u16, name: &str, unicast_response: bool, recursion: bool) -> Option<Vec<u8>> {
    query(id, name, TYPE_PTR, unicast_response, recursion)
}

/// A query with one question of any type (A for a name lookup, PTR for a reverse one).
pub fn query(id: u16, name: &str, qtype: u16, unicast_response: bool, recursion: bool) -> Option<Vec<u8>> {
    let mut out = Vec::with_capacity(64);
    u16be(&mut out, id);
    u16be(&mut out, if recursion { 0x0100 } else { 0 });
    u16be(&mut out, 1);
    u16be(&mut out, 0);
    u16be(&mut out, 0);
    u16be(&mut out, 0);
    for label in name.split('.') {
        let b = label.as_bytes();
        if b.is_empty() || b.len() > 63 {
            return None;
        }
        out.push(b.len() as u8);
        out.extend_from_slice(b);
    }
    out.push(0);
    u16be(&mut out, qtype);
    u16be(&mut out, if unicast_response { 0x8001 } else { 0x0001 });
    Some(out)
}

/// Transaction id of a message, or None if too short.
pub fn id(m: &[u8]) -> Option<u16> {
    (m.len() >= 2).then(|| u16::from_be_bytes([m[0], m[1]]))
}

fn rd16(m: &[u8], p: usize) -> Option<u16> {
    Some(u16::from_be_bytes([*m.get(p)?, *m.get(p + 1)?]))
}

/// Read a possibly compressed name at *pos, advancing *pos past it.
pub fn read_name(m: &[u8], pos: &mut usize) -> Option<String> {
    let mut out = String::new();
    let mut p = *pos;
    let mut jumps = 0;
    let mut jumped = false;
    loop {
        let l = *m.get(p)? as usize;
        if l == 0 {
            p += 1;
            break;
        }
        if l & 0xc0 == 0xc0 {
            jumps += 1;
            if jumps > 16 {
                return None;
            }
            let target = ((l & 0x3f) << 8) | *m.get(p + 1)? as usize;
            if !jumped {
                *pos = p + 2;
            }
            jumped = true;
            p = target;
            continue;
        }
        if l > 63 || p + 1 + l > m.len() {
            return None;
        }
        if !out.is_empty() {
            out.push('.');
        }
        out.push_str(&String::from_utf8_lossy(&m[p + 1..p + 1 + l]));
        p += 1 + l;
        if out.len() > 1024 {
            return None;
        }
    }
    if !jumped {
        *pos = p;
    }
    Some(out)
}

/// Every answer, authority and additional record. Returns what it could read
/// from a malformed message instead of failing.
pub fn parse(m: &[u8]) -> Vec<Record> {
    let mut out = Vec::new();
    let _ = parse_into(m, &mut out);
    out
}

fn parse_into(m: &[u8], out: &mut Vec<Record>) -> Option<()> {
    if m.len() < 12 {
        return None;
    }
    let qd = rd16(m, 4)?;
    let total = rd16(m, 6)? as usize + rd16(m, 8)? as usize + rd16(m, 10)? as usize;
    let mut pos = 12;
    for _ in 0..qd {
        read_name(m, &mut pos)?;
        pos += 4;
    }
    for _ in 0..total {
        if pos >= m.len() {
            break;
        }
        let name = read_name(m, &mut pos)?;
        let p = pos;
        if p + 10 > m.len() {
            break;
        }
        let rtype = rd16(m, p)?;
        let rdlen = rd16(m, p + 8)? as usize;
        let rd = p + 10;
        if rd + rdlen > m.len() {
            break;
        }
        let data = match rtype {
            TYPE_A if rdlen == 4 => Some(format!("{}.{}.{}.{}", m[rd], m[rd + 1], m[rd + 2], m[rd + 3])),
            TYPE_AAAA if rdlen == 16 => Some((0..8).map(|i| format!("{:x}", u16::from_be_bytes([m[rd + 2 * i], m[rd + 2 * i + 1]]))).collect::<Vec<_>>().join(":")),
            TYPE_PTR => read_name(m, &mut rd.clone()),
            TYPE_SRV if rdlen > 6 => read_name(m, &mut (rd + 6)),
            _ => None,
        };
        out.push(Record { name, rtype, data });
        pos = rd + rdlen;
    }
    Some(())
}

/// The response code (0 = no error, 3 = no such name), or None if too short.
pub fn rcode(m: &[u8]) -> Option<u8> {
    (m.len() >= 4).then(|| m[3] & 0x0f)
}

/// True when the message has the QR (response) bit set.
pub fn is_response(m: &[u8]) -> bool {
    m.len() >= 12 && m[2] & 0x80 != 0
}

// ------------------------------------------------------------------- NetBIOS

#[derive(Debug, Clone, PartialEq)]
pub struct NetbiosStatus {
    pub name: Option<String>,
    /// Lower-case colon form, or None when the host reported all zeros.
    pub mac: Option<String>,
}

/// NetBIOS node status request (RFC 1002, NBSTAT) for the wildcard name "*".
pub fn netbios_request(id: u16) -> Vec<u8> {
    let mut q = vec![0u8; 50];
    q[0] = (id >> 8) as u8;
    q[1] = id as u8;
    q[5] = 1; // QDCOUNT
    q[12] = 0x20;
    let mut raw = [0u8; 16];
    raw[0] = b'*';
    for i in 0..16 {
        q[13 + 2 * i] = b'A' + ((raw[i] >> 4) & 15);
        q[14 + 2 * i] = b'A' + (raw[i] & 15);
    }
    q[47] = 0x21; // NBSTAT
    q[49] = 1; // IN
    q
}

pub fn format_mac(b: &[u8]) -> String {
    b.iter().map(|x| format!("{x:02x}")).collect::<Vec<_>>().join(":")
}

/// Parse a node status response, or None if it is not one.
pub fn netbios_parse(m: &[u8]) -> Option<NetbiosStatus> {
    if m.len() < 14 || m[2] & 0x80 == 0 {
        return None;
    }
    if rd16(m, 6)? < 1 {
        return None;
    }
    let mut p = 12;
    read_name(m, &mut p)?;
    if rd16(m, p)? != 0x21 {
        return None;
    }
    p += 10;
    let count = *m.get(p)? as usize;
    p += 1;
    let (mut unique, mut workstation) = (None::<String>, None::<String>);
    for _ in 0..count {
        if p + 18 > m.len() {
            return None;
        }
        let n = String::from_utf8_lossy(&m[p..p + 15]).trim().to_string();
        let suffix = m[p + 15];
        let group = m[p + 16] & 0x80 != 0;
        if !group && !n.is_empty() {
            if unique.is_none() {
                unique = Some(n.clone());
            }
            if suffix == 0 && workstation.is_none() {
                workstation = Some(n);
            }
        }
        p += 18;
    }
    let mac = m.get(p..p + 6).filter(|b| b.iter().any(|&x| x != 0)).map(format_mac);
    let name = workstation.or(unique);
    if name.is_none() && mac.is_none() {
        None
    } else {
        Some(NetbiosStatus { name, mac })
    }
}

// ------------------------------------------------------------ neighbor table

fn valid_mac(s: &str) -> Option<String> {
    let parts: Vec<&str> = s.split(':').collect();
    if parts.len() != 6 || !parts.iter().all(|p| p.len() == 2 && p.bytes().all(|c| c.is_ascii_hexdigit())) {
        return None;
    }
    let v = s.to_ascii_lowercase();
    (v != "00:00:00:00:00:00" && v != "ff:ff:ff:ff:ff:ff").then_some(v)
}

/// Entries of /proc/net/arp text (header line first). Incomplete entries
/// (flags 0x0) are skipped.
pub fn parse_proc_arp(text: &str) -> Vec<(u32, String)> {
    let mut out = Vec::new();
    for line in text.lines().skip(1) {
        let f: Vec<&str> = line.split_whitespace().collect();
        if f.len() >= 4 && f[2] != "0x0" {
            if let (Some(ip), Some(mac)) = (ipv4::parse_ipv4(f[0]), valid_mac(f[3])) {
                out.push((ip, mac));
            }
        }
    }
    out
}

/// Entries of `ip -4 neigh show` text.
pub fn parse_ip_neigh(text: &str) -> Vec<(u32, String)> {
    let mut out = Vec::new();
    for line in text.lines() {
        let f: Vec<&str> = line.split_whitespace().collect();
        if let Some(i) = f.iter().position(|x| *x == "lladdr") {
            if let (Some(ip), Some(mac)) = (f.first().and_then(|s| ipv4::parse_ipv4(s)), f.get(i + 1).and_then(|m| valid_mac(m))) {
                out.push((ip, mac));
            }
        }
    }
    out
}

/// Entries of `arp -a` text (macOS, BSD, Windows). Windows writes MACs with dashes.
pub fn parse_arp_a(text: &str) -> Vec<(u32, String)> {
    let mut out = Vec::new();
    for line in text.lines() {
        let mut ip = None;
        let mut mac = None;
        for tok in line.split_whitespace() {
            let t = tok.trim_matches(|c| c == '(' || c == ')');
            if ip.is_none() {
                ip = ipv4::parse_ipv4(t);
                if ip.is_some() {
                    continue;
                }
            }
            if mac.is_none() {
                let norm: String = t.replace('-', ":");
                // macOS drops leading zeros: 0:1a:2b:3:4:5
                let parts: Vec<&str> = norm.split(':').collect();
                if parts.len() == 6 && parts.iter().all(|p| (1..=2).contains(&p.len()) && p.bytes().all(|c| c.is_ascii_hexdigit())) {
                    let full = parts.iter().map(|p| format!("{:0>2}", p)).collect::<Vec<_>>().join(":");
                    mac = valid_mac(&full);
                }
            }
        }
        if let (Some(i), Some(m)) = (ip, mac) {
            out.push((i, m));
        }
    }
    out
}

/// Is the locally administered (randomized) bit set?
pub fn mac_is_local(mac: &str) -> bool {
    u8::from_str_radix(mac.get(0..2).unwrap_or("00"), 16).map(|b| b & 2 != 0).unwrap_or(false)
}

// -------------------------------------------------------------------- base64

const B64: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

pub fn b64_encode(data: &[u8]) -> String {
    let mut out = String::with_capacity((data.len() + 2) / 3 * 4);
    for c in data.chunks(3) {
        let n = (c[0] as u32) << 16 | (*c.get(1).unwrap_or(&0) as u32) << 8 | *c.get(2).unwrap_or(&0) as u32;
        out.push(B64[(n >> 18) as usize & 63] as char);
        out.push(B64[(n >> 12) as usize & 63] as char);
        out.push(if c.len() > 1 { B64[(n >> 6) as usize & 63] as char } else { '=' });
        out.push(if c.len() > 2 { B64[n as usize & 63] as char } else { '=' });
    }
    out
}

pub fn b64_decode(s: &str) -> Option<Vec<u8>> {
    let mut out = Vec::with_capacity(s.len() / 4 * 3);
    let mut acc = 0u32;
    let mut bits = 0;
    for &c in s.as_bytes() {
        let v = match c {
            b'A'..=b'Z' => c - b'A',
            b'a'..=b'z' => c - b'a' + 26,
            b'0'..=b'9' => c - b'0' + 52,
            b'+' | b'-' => 62,
            b'/' | b'_' => 63,
            b'=' => break,
            b'\n' | b'\r' | b' ' => continue,
            _ => return None,
        };
        acc = (acc << 6) | v as u32;
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out.push((acc >> bits) as u8);
        }
    }
    Some(out)
}

#[cfg(test)]
pub mod test_packets {
    //! Builders for DNS and NetBIOS responses, ported from TestPackets.java.
    use super::*;
    use std::collections::HashMap;

    fn name_at(o: &mut Vec<u8>, n: &str, seen: &mut HashMap<String, usize>, base: usize) {
        let mut rest = n.to_string();
        while !rest.is_empty() {
            if let Some(&ptr) = seen.get(&rest) {
                o.push(0xc0 | (ptr >> 8) as u8);
                o.push(ptr as u8);
                return;
            }
            seen.insert(rest.clone(), base + o.len());
            let (label, tail) = match rest.find('.') {
                Some(d) => (rest[..d].to_string(), rest[d + 1..].to_string()),
                None => (rest.clone(), String::new()),
            };
            o.push(label.len() as u8);
            o.extend_from_slice(label.as_bytes());
            rest = tail;
        }
        o.push(0);
    }

    pub fn response(id: u16, records: &[(&str, u16, &str)]) -> Vec<u8> {
        let mut o = Vec::new();
        u16be(&mut o, id);
        u16be(&mut o, 0x8400);
        u16be(&mut o, 0);
        u16be(&mut o, records.len() as u16);
        u16be(&mut o, 0);
        u16be(&mut o, 0);
        let mut seen = HashMap::new();
        for (name, rtype, data) in records {
            let mut tmp = Vec::new();
            let base = o.len();
            name_at(&mut tmp, name, &mut seen, base);
            o.extend_from_slice(&tmp);
            u16be(&mut o, *rtype);
            u16be(&mut o, 0x8001);
            u16be(&mut o, 0);
            u16be(&mut o, 120);
            if *rtype == TYPE_A {
                u16be(&mut o, 4);
                for p in data.split('.') {
                    o.push(p.parse().unwrap());
                }
            } else {
                let start = o.len() + 2;
                let mut tmp = Vec::new();
                name_at(&mut tmp, data, &mut seen, start);
                u16be(&mut o, tmp.len() as u16);
                o.extend_from_slice(&tmp);
            }
        }
        o
    }

    pub fn netbios_response(id: u16, names: &[(&str, u8, bool)], mac: [u8; 6]) -> Vec<u8> {
        let mut o = Vec::new();
        u16be(&mut o, id);
        u16be(&mut o, 0x8400);
        u16be(&mut o, 0);
        u16be(&mut o, 1);
        u16be(&mut o, 0);
        u16be(&mut o, 0);
        let q = netbios_request(id);
        o.extend_from_slice(&q[12..46]);
        u16be(&mut o, 0x21);
        u16be(&mut o, 1);
        u16be(&mut o, 0);
        u16be(&mut o, 0);
        u16be(&mut o, (1 + 18 * names.len() + 6 + 40) as u16);
        o.push(names.len() as u8);
        for (n, suffix, group) in names {
            let mut b = [b' '; 15];
            b[..n.len()].copy_from_slice(n.as_bytes());
            o.extend_from_slice(&b);
            o.push(*suffix);
            o.push(if *group { 0x84 } else { 0x04 });
            o.push(0);
        }
        o.extend_from_slice(&mac);
        o.extend_from_slice(&[0u8; 40]);
        o
    }
}

#[cfg(test)]
mod tests {
    use super::test_packets::*;
    use super::*;

    #[test]
    fn reverse() {
        assert_eq!(reverse_name(ipv4::parse_ipv4("192.168.1.10").unwrap()), "10.1.168.192.in-addr.arpa");
    }

    #[test]
    fn ptr_query_bytes() {
        let q = ptr_query(0x1234, "_services._dns-sd._udp.local", false, false).unwrap();
        assert_eq!(&q[..12], &[0x12, 0x34, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0]);
        assert_eq!(q.len(), 12 + 1 + 9 + 1 + 7 + 1 + 4 + 1 + 5 + 1 + 4);
        assert_eq!(q[12], 9);
        assert_eq!(q[q.len() - 4], 0);
        assert_eq!(q[q.len() - 3], 12);
        assert_eq!(q[q.len() - 1], 1);
        let qu = ptr_query(1, "a.local", true, false).unwrap();
        assert_eq!(qu[qu.len() - 2], 0x80);
        let rd = ptr_query(1, "a.local", false, true).unwrap();
        assert_eq!(rd[2], 1);
        assert!(ptr_query(1, "a..b", false, false).is_none());
    }

    fn sample() -> Vec<u8> {
        response(7, &[
            ("10.1.168.192.in-addr.arpa", TYPE_PTR, "printer.local"),
            ("printer.local", TYPE_A, "192.168.1.10"),
            ("_services._dns-sd._udp.local", TYPE_PTR, "_ipp._tcp.local"),
        ])
    }

    #[test]
    fn parse_response() {
        let m = sample();
        assert_eq!(id(&m), Some(7));
        let rs = parse(&m);
        assert_eq!(rs.len(), 3);
        assert_eq!(rs[0].name, "10.1.168.192.in-addr.arpa");
        assert_eq!(rs[0].data.as_deref(), Some("printer.local"));
        assert_eq!(rs[1].rtype, TYPE_A);
        assert_eq!(rs[1].data.as_deref(), Some("192.168.1.10"));
        assert_eq!(rs[2].data.as_deref(), Some("_ipp._tcp.local"));
    }

    #[test]
    fn malformed_never_panics() {
        let m = sample();
        for cut in 0..m.len() {
            parse(&m[..cut]);
            netbios_parse(&m[..cut]);
        }
        let lp = [0, 0, 0x84, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0xc0, 12, 0, 12, 0, 1, 0, 0, 0, 0, 0, 0];
        assert!(parse(&lp).is_empty());
    }

    #[test]
    fn netbios_request_encodes_wildcard() {
        let q = netbios_request(0x4e01);
        assert_eq!(q.len(), 50);
        assert_eq!(q[12], 0x20);
        assert_eq!(q[13], b'C');
        assert_eq!(q[14], b'K');
        assert_eq!(q[15], b'A');
        assert_eq!(q[47], 0x21);
    }

    #[test]
    fn netbios_response_parse() {
        let r = netbios_response(0x4e01, &[("WORKGROUP", 0, true), ("DESKTOP-ABC", 0, false)], [0, 0x1a, 0x2b, 0x3c, 0x4d, 0x5e]);
        let s = netbios_parse(&r).unwrap();
        assert_eq!(s.name.as_deref(), Some("DESKTOP-ABC"));
        assert_eq!(s.mac.as_deref(), Some("00:1a:2b:3c:4d:5e"));
        let z = netbios_parse(&netbios_response(1, &[("NAS", 0x20, false)], [0; 6])).unwrap();
        assert_eq!(z.name.as_deref(), Some("NAS"));
        assert_eq!(z.mac, None);
        for cut in 0..r.len() {
            netbios_parse(&r[..cut]);
        }
    }

    #[test]
    fn neighbor_tables() {
        let proc_arp = "IP address       HW type     Flags       HW address            Mask     Device\n\
            192.168.1.1      0x1         0x2         aa:bb:cc:dd:ee:01     *        wlan0\n\
            192.168.1.9      0x1         0x0         00:00:00:00:00:00     *        wlan0\n\
            192.168.1.20     0x1         0x2         AA:BB:CC:DD:EE:14     *        wlan0\n";
        assert_eq!(parse_proc_arp(proc_arp), vec![
            (0xc0a80101, "aa:bb:cc:dd:ee:01".to_string()),
            (0xc0a80114, "aa:bb:cc:dd:ee:14".to_string()),
        ]);
        let neigh = "192.168.1.1 dev wlan0 lladdr aa:bb:cc:dd:ee:01 REACHABLE\n192.168.1.5 dev wlan0 FAILED\n";
        assert_eq!(parse_ip_neigh(neigh), vec![(0xc0a80101, "aa:bb:cc:dd:ee:01".to_string())]);
        let mac_os = "? (192.168.1.1) at 0:1a:2b:3:4:5 on en0 ifscope [ethernet]\n";
        assert_eq!(parse_arp_a(mac_os), vec![(0xc0a80101, "00:1a:2b:03:04:05".to_string())]);
        let win = "  192.168.1.1           aa-bb-cc-dd-ee-01     dynamic\n  192.168.1.255         ff-ff-ff-ff-ff-ff     static\n";
        assert_eq!(parse_arp_a(win), vec![(0xc0a80101, "aa:bb:cc:dd:ee:01".to_string())]);
    }

    #[test]
    fn base64_round_trip() {
        for n in 0..20usize {
            let d: Vec<u8> = (0..n as u8).map(|x| x.wrapping_mul(37)).collect();
            assert_eq!(b64_decode(&b64_encode(&d)).unwrap(), d);
        }
        assert_eq!(b64_encode(b"Man"), "TWFu");
        assert_eq!(b64_encode(b"Ma"), "TWE=");
        assert!(b64_decode("@@").is_none());
    }

    #[test]
    fn local_mac_bit() {
        assert!(mac_is_local("da:a1:19:00:00:01"));
        assert!(!mac_is_local("00:1a:2b:3c:4d:5e"));
    }
}
