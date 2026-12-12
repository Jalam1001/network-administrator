//! Network Administrator shared core.
//!
//! Pure, verifiable functions shared by every platform. Nothing here touches
//! the network. v0.1 added the toolchain proofs (checksums, CRC-32); v0.2
//! adds IPv4 scan-range parsing and validation for Network Discovery, so the
//! dashboard rejects a range before any platform starts probing.
//!
//! The WASM ABI is plain `extern "C"` with no generated bindings: JavaScript
//! writes input bytes into a fixed scratch buffer exported by the module and
//! then calls a function with the input length.

// The WASM build is no_std: it needs no allocator, and dropping std keeps
// the module small (no formatting or panic machinery). Tests use std.
#![cfg_attr(target_arch = "wasm32", no_std)]

#[cfg(target_arch = "wasm32")]
#[panic_handler]
fn panic(_: &core::panic::PanicInfo) -> ! {
    core::arch::wasm32::unreachable()
}

/// Size of the shared input buffer in bytes.
pub const BUFFER_CAPACITY: usize = 64 * 1024;

/// Returned by buffer-based functions when the requested length is too large.
pub const ERR_TOO_LARGE: u32 = u32::MAX;

const fn parse_u32(s: &str) -> u32 {
    let b = s.as_bytes();
    let mut i = 0;
    let mut v: u32 = 0;
    while i < b.len() {
        v = v * 10 + (b[i] - b'0') as u32;
        i += 1;
    }
    v
}

/// Crate version packed as `major << 16 | minor << 8 | patch`.
pub const VERSION_PACKED: u32 = (parse_u32(env!("CARGO_PKG_VERSION_MAJOR")) << 16)
    | (parse_u32(env!("CARGO_PKG_VERSION_MINOR")) << 8)
    | parse_u32(env!("CARGO_PKG_VERSION_PATCH"));

/// RFC 1071 Internet checksum (one's complement of the one's complement sum
/// of 16-bit big-endian words; an odd trailing byte is padded with zero).
pub fn internet_checksum(data: &[u8]) -> u16 {
    let mut sum: u32 = 0;
    let mut chunks = data.chunks_exact(2);
    for c in &mut chunks {
        sum += u16::from_be_bytes([c[0], c[1]]) as u32;
        // Fold early so the accumulator can never overflow.
        sum = (sum & 0xffff) + (sum >> 16);
    }
    if let [last] = chunks.remainder() {
        sum += (*last as u32) << 8;
    }
    while sum >> 16 != 0 {
        sum = (sum & 0xffff) + (sum >> 16);
    }
    !(sum as u16)
}

/// CRC-32 (IEEE 802.3, reflected, polynomial 0xEDB88320).
pub fn crc32(data: &[u8]) -> u32 {
    let mut crc: u32 = 0xffff_ffff;
    for &byte in data {
        crc ^= byte as u32;
        for _ in 0..8 {
            let mask = (crc & 1).wrapping_neg();
            crc = (crc >> 1) ^ (0xedb8_8320 & mask);
        }
    }
    !crc
}

// ---------------------------------------------------------------------------
// IPv4 scan ranges (v0.2, Network Discovery)
// ---------------------------------------------------------------------------

/// Largest number of addresses a single scan may cover.
pub const MAX_SCAN_ADDRESSES: u32 = 1024;

/// Why a scan range was rejected. The numeric codes are the WASM ABI.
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

fn prefix_mask(p: u32) -> u32 {
    if p == 0 { 0 } else { u32::MAX << (32 - p) }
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
        if p <= 30 { (net + 1, bcast - 1) } else { (net, bcast) }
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

// ---------------------------------------------------------------------------
// WebAssembly exports
// ---------------------------------------------------------------------------

static mut BUFFER: [u8; BUFFER_CAPACITY] = [0; BUFFER_CAPACITY];

fn input(len: u32) -> Option<&'static [u8]> {
    let len = len as usize;
    if len > BUFFER_CAPACITY {
        return None;
    }
    // SAFETY: single-threaded WASM instance; the buffer is only read here and
    // only written by the host between calls.
    let buf = unsafe { &*core::ptr::addr_of!(BUFFER) };
    Some(&buf[..len])
}

/// Packed crate version (see [`VERSION_PACKED`]).
#[no_mangle]
pub extern "C" fn na_version() -> u32 {
    VERSION_PACKED
}

/// Wrapping 32-bit addition. The simplest possible round trip.
#[no_mangle]
pub extern "C" fn na_add(a: i32, b: i32) -> i32 {
    a.wrapping_add(b)
}

/// Address of the shared input buffer in linear memory.
#[no_mangle]
pub extern "C" fn na_buffer_ptr() -> *mut u8 {
    core::ptr::addr_of_mut!(BUFFER) as *mut u8
}

/// Capacity of the shared input buffer.
#[no_mangle]
pub extern "C" fn na_buffer_capacity() -> u32 {
    BUFFER_CAPACITY as u32
}

/// Internet checksum of the first `len` buffer bytes, or `ERR_TOO_LARGE`.
#[no_mangle]
pub extern "C" fn na_internet_checksum(len: u32) -> u32 {
    input(len).map_or(ERR_TOO_LARGE, |d| internet_checksum(d) as u32)
}

/// CRC-32 of the first `len` buffer bytes, or `ERR_TOO_LARGE`.
///
/// Note: a real CRC can legitimately equal 0xFFFFFFFF; callers must check
/// `len <= na_buffer_capacity()` themselves if they need to tell them apart.
#[no_mangle]
pub extern "C" fn na_crc32(len: u32) -> u32 {
    input(len).map_or(ERR_TOO_LARGE, crc32)
}

static mut RANGE_RESULT: [u32; 3] = [0; 3];

/// Parse the first `len` buffer bytes (UTF-8) as a scan range. Returns 0 on
/// success, with first, last and count readable through `na_range_first`,
/// `na_range_last` and `na_range_count`, or a positive `RangeError` code.
#[no_mangle]
pub extern "C" fn na_parse_range(len: u32) -> u32 {
    let Some(bytes) = input(len) else { return RangeError::Syntax as u32 };
    let Ok(text) = core::str::from_utf8(bytes) else { return RangeError::Syntax as u32 };
    match parse_range(text) {
        Ok(r) => {
            // SAFETY: single-threaded WASM instance.
            unsafe { *core::ptr::addr_of_mut!(RANGE_RESULT) = [r.first, r.last, r.count()] };
            0
        }
        Err(e) => e as u32,
    }
}

#[no_mangle]
pub extern "C" fn na_range_first() -> u32 {
    // SAFETY: single-threaded WASM instance.
    unsafe { (*core::ptr::addr_of!(RANGE_RESULT))[0] }
}

#[no_mangle]
pub extern "C" fn na_range_last() -> u32 {
    // SAFETY: single-threaded WASM instance.
    unsafe { (*core::ptr::addr_of!(RANGE_RESULT))[1] }
}

#[no_mangle]
pub extern "C" fn na_range_count() -> u32 {
    // SAFETY: single-threaded WASM instance.
    unsafe { (*core::ptr::addr_of!(RANGE_RESULT))[2] }
}

/// 1 if `addr` is in an address block a scan may target, else 0.
#[no_mangle]
pub extern "C" fn na_is_local_ipv4(addr: u32) -> u32 {
    local_block(addr).is_some() as u32
}

/// Maximum scan size, so the UI and the engines agree on one number.
#[no_mangle]
pub extern "C" fn na_max_scan_addresses() -> u32 {
    MAX_SCAN_ADDRESSES
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn version_matches_cargo() {
        assert_eq!(VERSION_PACKED, (0 << 16) | (2 << 8) | 0);
        assert_eq!(na_version(), VERSION_PACKED);
    }

    #[test]
    fn add_wraps() {
        assert_eq!(na_add(2, 40), 42);
        assert_eq!(na_add(i32::MAX, 1), i32::MIN);
    }

    #[test]
    fn rfc1071_example() {
        // RFC 1071 section 3 example: sum is 0xddf2, checksum is its complement.
        let data = [0x00, 0x01, 0xf2, 0x03, 0xf4, 0xf5, 0xf6, 0xf7];
        assert_eq!(internet_checksum(&data), 0x220d);
    }

    #[test]
    fn ipv4_header() {
        let mut hdr = [
            0x45, 0x00, 0x00, 0x73, 0x00, 0x00, 0x40, 0x00, 0x40, 0x11, 0x00, 0x00, 0xc0, 0xa8,
            0x00, 0x01, 0xc0, 0xa8, 0x00, 0xc7,
        ];
        assert_eq!(internet_checksum(&hdr), 0xb861);
        hdr[10] = 0xb8;
        hdr[11] = 0x61;
        assert_eq!(internet_checksum(&hdr), 0x0000);
    }

    #[test]
    fn odd_length_and_empty() {
        assert_eq!(internet_checksum(&[]), 0xffff);
        assert_eq!(internet_checksum(&[0x01]), !0x0100u16);
    }

    #[test]
    fn crc32_check_value() {
        assert_eq!(crc32(b"123456789"), 0xcbf4_3926);
        assert_eq!(crc32(b""), 0);
    }

    #[test]
    fn buffer_bounds() {
        assert_eq!(na_crc32(BUFFER_CAPACITY as u32 + 1), ERR_TOO_LARGE);
        assert_eq!(na_internet_checksum(u32::MAX), ERR_TOO_LARGE);
    }

    fn fmt(a: u32) -> String {
        format!("{}.{}.{}.{}", a >> 24, (a >> 16) & 255, (a >> 8) & 255, a & 255)
    }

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
                Ok(r) => format!("ok {} {} {}", fmt(r.first), fmt(r.last), r.count()),
                Err(e) => format!("err {}", e.name()),
            };
            assert_eq!(got, want.trim(), "input {:?}", input);
            n += 1;
        }
        assert!(n >= 30, "only {n} vectors");
    }

    #[test]
    fn range_wasm_abi() {
        let text = b"192.168.1.0/24";
        unsafe { core::ptr::copy_nonoverlapping(text.as_ptr(), na_buffer_ptr(), text.len()) };
        assert_eq!(na_parse_range(text.len() as u32), 0);
        assert_eq!(na_range_first(), 0xc0a8_0101);
        assert_eq!(na_range_last(), 0xc0a8_01fe);
        assert_eq!(na_range_count(), 254);
        assert_eq!(na_is_local_ipv4(0x0808_0808), 0);
        assert_eq!(na_is_local_ipv4(0x0a00_0001), 1);
    }
}
