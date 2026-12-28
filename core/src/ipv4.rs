//! IPv4 addresses and scan ranges. Moved from v0.2.0's lib.rs unchanged in
//! behaviour; tests/range-vectors.txt is still the shared definition.

/// Largest number of addresses a single scan may cover.
pub const MAX_SCAN_ADDRESSES: u32 = 1024;

/// Why a scan range was rejected. The numeric codes are part of the WASM ABI.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RangeError {
    Syntax = 1,
    Public = 2,
    TooLarge = 3,
    Reversed = 4,
    SpansBlocks = 5,
}

impl RangeError {
    pub fn name(self) -> &'static str {
        match self {
            RangeError::Syntax => "syntax",
            RangeError::Public => "public",
            RangeError::TooLarge => "too_large",
            RangeError::Reversed => "reversed",
            RangeError::SpansBlocks => "spans_blocks",
        }
    }
}

/// User-facing text for range and engine error codes (same wording as v0.3.0).
pub fn message(code: &str) -> String {
    match code {
        "syntax" => "Not a valid range. Use 192.168.1.0/24, 192.168.1.10-192.168.1.50, 192.168.1.10-50 or one address.".into(),
        "public" => "Only private (10.x, 172.16-31.x, 192.168.x), link-local (169.254.x) or loopback (127.x) addresses can be scanned.".into(),
        "too_large" => "Too many addresses. One scan covers at most 1024 addresses (a /22).".into(),
        "reversed" => "The end of the range comes before the start.".into(),
        "spans_blocks" => "The range crosses from one private block into another.".into(),
        "busy" => "A scan is already running.".into(),
        "empty" => "There are no listed devices to refresh.".into(),
        "not_authorized" => "Tick \"I administer this network or have permission to scan it\" first.".into(),
        other => format!("Refused: {other}"),
    }
}

/// An inclusive range of IPv4 addresses as big-endian integers.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Ipv4Range {
    pub first: u32,
    pub last: u32,
}

impl Ipv4Range {
    pub fn count(&self) -> u32 {
        self.last - self.first + 1
    }
    pub fn contains(&self, a: u32) -> bool {
        a >= self.first && a <= self.last
    }
}

/// Address blocks a scan may target: private (RFC 1918), link-local and
/// loopback. Returns (base, prefix) of the block containing `a`.
pub fn local_block(a: u32) -> Option<(u32, u32)> {
    const BLOCKS: [(u32, u32); 5] = [
        (0x0a00_0000, 8),  // 10.0.0.0/8
        (0xac10_0000, 12), // 172.16.0.0/12
        (0xc0a8_0000, 16), // 192.168.0.0/16
        (0xa9fe_0000, 16), // 169.254.0.0/16
        (0x7f00_0000, 8),  // 127.0.0.0/8
    ];
    BLOCKS.iter().copied().find(|&(base, p)| a & prefix_mask(p) == base)
}

pub fn is_local(a: u32) -> bool {
    local_block(a).is_some()
}

pub fn prefix_mask(p: u32) -> u32 {
    if p == 0 {
        0
    } else if p >= 32 {
        u32::MAX
    } else {
        u32::MAX << (32 - p)
    }
}

/// Decimal value of ASCII digits already checked by the caller (at most 3).
fn digits(b: &[u8]) -> u32 {
    b.iter().fold(0, |v, &c| v * 10 + (c - b'0') as u32)
}

fn parse_octet(s: &str) -> Option<u32> {
    let b = s.as_bytes();
    if b.is_empty() || b.len() > 3 || !b.iter().all(u8::is_ascii_digit) {
        return None;
    }
    if b.len() > 1 && b[0] == b'0' {
        return None; // leading zeros are ambiguous (octal in some parsers)
    }
    let v = digits(b);
    (v <= 255).then_some(v)
}

/// Parse a dotted-quad IPv4 address.
pub fn parse_ipv4(s: &str) -> Option<u32> {
    let mut v = 0u32;
    let mut n = 0;
    for part in s.split('.') {
        n += 1;
        if n > 4 {
            return None;
        }
        v = (v << 8) | parse_octet(part)?;
    }
    (n == 4).then_some(v)
}

pub fn format(a: u32) -> String {
    format!("{}.{}.{}.{}", a >> 24, (a >> 16) & 255, (a >> 8) & 255, a & 255)
}

/// Network address and prefix as text, e.g. "192.168.1.0/24".
pub fn subnet(a: u32, p: u32) -> String {
    format!("{}/{}", format(a & prefix_mask(p)), p)
}

/// The default scan range offered for an interface: the whole subnet for a
/// /22 or smaller, otherwise the /24 that holds the address. None outside
/// private, link-local and loopback space.
pub fn suggest(a: u32, prefix: u32) -> Option<String> {
    if !is_local(a) {
        return None;
    }
    let p = if prefix < 22 { 24 } else { prefix.min(32) };
    Some(subnet(a, p))
}

/// Parse a scan range: `A.B.C.D`, `A.B.C.D/P`, `A.B.C.D-E.F.G.H` or
/// `A.B.C.D-N`. See tests/range-vectors.txt for the exact rules.
pub fn parse_range(text: &str) -> Result<Ipv4Range, RangeError> {
    let t = text.trim_ascii();
    let (first, last) = if let Some((addr, p)) = t.split_once('/') {
        let a = parse_ipv4(addr.trim_ascii()).ok_or(RangeError::Syntax)?;
        let p = p.trim_ascii();
        if p.is_empty() || p.len() > 2 || !p.bytes().all(|c| c.is_ascii_digit()) {
            return Err(RangeError::Syntax);
        }
        let p = digits(p.as_bytes());
        if p > 32 {
            return Err(RangeError::Syntax);
        }
        let net = a & prefix_mask(p);
        let bcast = net | !prefix_mask(p);
        if p <= 30 {
            (net + 1, bcast - 1)
        } else {
            (net, bcast)
        }
    } else if let Some((a, b)) = t.split_once('-') {
        let first = parse_ipv4(a.trim_ascii()).ok_or(RangeError::Syntax)?;
        let b = b.trim_ascii();
        let last = if b.contains('.') {
            parse_ipv4(b).ok_or(RangeError::Syntax)?
        } else {
            (first & 0xffff_ff00) | parse_octet(b).ok_or(RangeError::Syntax)?
        };
        if last < first {
            return Err(RangeError::Reversed);
        }
        (first, last)
    } else {
        let a = parse_ipv4(t).ok_or(RangeError::Syntax)?;
        (a, a)
    };
    let (Some(b1), Some(b2)) = (local_block(first), local_block(last)) else {
        return Err(RangeError::Public);
    };
    if b1 != b2 {
        return Err(RangeError::SpansBlocks);
    }
    if (last - first) >= MAX_SCAN_ADDRESSES {
        return Err(RangeError::TooLarge);
    }
    Ok(Ipv4Range { first, last })
}

/// "254 addresses: 192.168.1.1 to 192.168.1.254" (v0.3.0 wording).
pub fn describe(r: &Ipv4Range) -> String {
    let n = r.count();
    let mut s = format!("{n} address{}: {}", if n == 1 { "" } else { "es" }, format(r.first));
    if n > 1 {
        s.push_str(" to ");
        s.push_str(&format(r.last));
    }
    s
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn shared_range_vectors() {
        let text = include_str!("../../tests/range-vectors.txt");
        let mut n = 0;
        for line in text.lines() {
            if line.trim_start().starts_with('#') || line.trim().is_empty() {
                continue;
            }
            let (input, want) = line.split_once('|').expect("vector needs |");
            let got = match parse_range(input) {
                Ok(r) => format!("ok {} {} {}", format(r.first), format(r.last), r.count()),
                Err(e) => format!("err {}", e.name()),
            };
            assert_eq!(got, want.trim(), "input {:?}", input);
            n += 1;
        }
        assert!(n >= 30, "only {n} vectors");
    }

    #[test]
    fn suggest_matches_v030() {
        let a = parse_ipv4("192.168.1.37").unwrap();
        assert_eq!(suggest(a, 24).as_deref(), Some("192.168.1.0/24"));
        assert_eq!(suggest(a, 16).as_deref(), Some("192.168.1.0/24"));
        assert_eq!(suggest(a, 22).as_deref(), Some("192.168.0.0/22"));
        assert_eq!(suggest(parse_ipv4("8.8.8.8").unwrap(), 24), None);
    }

    #[test]
    fn describe_wording() {
        assert_eq!(describe(&parse_range("10.0.0.0/30").unwrap()), "2 addresses: 10.0.0.1 to 10.0.0.2");
        assert_eq!(describe(&parse_range("10.0.0.5").unwrap()), "1 address: 10.0.0.5");
    }
}
