//! Network Administrator shared core.
//!
//! v0.1 contains only small, pure, verifiable functions used to prove that
//! the WebAssembly toolchain works end to end. Nothing here touches the
//! network. Real modules will be added in later releases.
//!
//! The WASM ABI is plain `extern "C"` with no generated bindings: JavaScript
//! writes input bytes into a fixed scratch buffer exported by the module and
//! then calls a function with the input length.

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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn version_matches_cargo() {
        assert_eq!(VERSION_PACKED, (0 << 16) | (1 << 8) | 0);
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
}
