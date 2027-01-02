//! Network Administrator shared core, compiled to WebAssembly.
//!
//! Everything the app decides is here: scan ranges, the Network Discovery
//! engine (probe plan, packets, parsing, results), network descriptions,
//! and Network Topology (model, layout, SVG, HTML and snapshot files). The
//! Android app and the web app load the same .wasm file; the hosts only
//! provide sockets, the network list and files.
//!
//! ABI (plain extern "C", no generated bindings): the host allocates input
//! with `na_alloc`, writes the operation name and a JSON argument, calls
//! `na_call`, and reads the JSON answer from `na_result_ptr`/`na_result_len`.

pub mod engine;
/// Network Diagnostics (Phase 4, v0.7.0).
pub mod diag;
/// Device Inventory (Phase 3, v0.6.0).
pub mod inventory;
pub mod ipv4;
pub mod json;
pub mod net;
/// Network Topology (Phase 2, v0.5.0). On by default since v0.5.0 (cargo feature "topology").
#[cfg(feature = "topology")]
pub mod topo;
/// Topology comparison (v0.5.0).
#[cfg(feature = "topology")]
pub mod compare;
pub mod wire;
pub mod remote;
pub mod term;
/// Service Monitoring (Phase 6, v0.9.0).
pub mod svc;

use std::cell::RefCell;

use json::{obj, Value};

pub const ABI_VERSION: u32 = 2;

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

pub const VERSION: &str = env!("CARGO_PKG_VERSION");

/// RFC 1071 Internet checksum (kept from v0.1; used by the self-test).
pub fn internet_checksum(data: &[u8]) -> u16 {
    let mut sum: u32 = 0;
    let mut chunks = data.chunks_exact(2);
    for c in &mut chunks {
        sum += u16::from_be_bytes([c[0], c[1]]) as u32;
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

/// CRC-32 (IEEE 802.3). Kept from v0.1; used by the self-test.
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

thread_local! {
    static ENGINE: RefCell<engine::Engine> = RefCell::new(engine::Engine::new());
    static RESULT: RefCell<Vec<u8>> = const { RefCell::new(Vec::new()) };
}

fn now_of(v: &Value) -> i64 {
    v.get("now").as_i64().unwrap_or(0)
}

fn reject(code: &str) -> Value {
    obj(vec![("ok", false.into()), ("code", code.into()), ("message", ipv4::message(code).into())])
}

#[cfg(feature = "topology")]
fn scans_of(v: &Value) -> Vec<Value> {
    v.get("scans").as_arr().to_vec()
}

#[cfg(feature = "topology")]
fn cols_of(v: &Value) -> u32 {
    v.get("cols").as_u32().unwrap_or(2)
}

fn selftest() -> Value {
    let mut checks: Vec<Value> = Vec::new();
    let mut add = |name: &str, ok: bool| checks.push(obj(vec![("name", name.into()), ("ok", ok.into())]));
    add("CRC-32 check value", crc32(b"123456789") == 0xcbf4_3926);
    add("RFC 1071 checksum", internet_checksum(&[0x00, 0x01, 0xf2, 0x03, 0xf4, 0xf5, 0xf6, 0xf7]) == 0x220d);
    add("Range 192.168.1.0/24", ipv4::parse_range("192.168.1.0/24").map(|r| r.count() == 254).unwrap_or(false));
    add("Public range refused", ipv4::parse_range("8.8.8.0/24") == Err(ipv4::RangeError::Public));
    add("JSON round trip", json::parse(r#"{"a":[1,"é",null]}"#).map(|v| v.to_json() == r#"{"a":[1,"é",null]}"#).unwrap_or(false));
    add("DNS PTR query", wire::ptr_query(1, "a.local", false, false).map(|q| q.len() == 25).unwrap_or(false));
    add("NetBIOS request", wire::netbios_request(1).len() == 50);
    add("Base64", wire::b64_decode(&wire::b64_encode(b"netadmin")).as_deref() == Some(b"netadmin".as_slice()));
    let total = checks.len();
    let passed = checks.iter().filter(|c| c.get("ok").truthy()).count();
    obj(vec![("passed", passed.into()), ("total", total.into()), ("checks", Value::Arr(checks))])
}

/// Run one operation. Every answer is a JSON object.
pub fn call(op: &str, input: &str) -> Result<Value, String> {
    let v = if input.trim().is_empty() { Value::Obj(Vec::new()) } else { json::parse(input)? };
    let out = match op {
        "core.info" => obj(vec![
            ("name", "netadmin-core".into()),
            ("version", VERSION.into()),
            ("abi", ABI_VERSION.into()),
            ("maxScanAddresses", ipv4::MAX_SCAN_ADDRESSES.into()),
            ("topology", cfg!(feature = "topology").into()),
            ("inventory", true.into()),
            ("diagnostics", true.into()),
            ("remote", true.into()),
            ("terminal", true.into()),
            ("services", true.into()),
        ]),
        "core.selftest" => selftest(),
        "range.check" => {
            let t = v.get("text").str_or("");
            if t.trim().is_empty() {
                obj(vec![("state", "empty".into())])
            } else {
                match ipv4::parse_range(t) {
                    Ok(r) => obj(vec![
                        ("state", "ok".into()),
                        ("first", ipv4::format(r.first).into()),
                        ("last", ipv4::format(r.last).into()),
                        ("count", r.count().into()),
                        ("description", ipv4::describe(&r).into()),
                    ]),
                    Err(e) => obj(vec![("state", "invalid".into()), ("code", e.name().into()), ("message", ipv4::message(e.name()).into())]),
                }
            }
        }
        "range.message" => obj(vec![("message", ipv4::message(v.get("code").str_or("")).into())]),
        "net.describe" => net::describe_all(v.get("host")),
        "scan.start" | "scan.refresh" => ENGINE.with(|e| {
            let mut e = e.borrow_mut();
            let now = now_of(&v);
            let r = if op == "scan.start" { e.start(&v, now) } else { e.refresh(&v, now) };
            match r {
                Ok(actions) => obj(vec![("ok", true.into()), ("actions", Value::Arr(actions)), ("snapshot", e.snapshot(now))]),
                Err(code) => reject(&code),
            }
        }),
        "scan.feed" => ENGINE.with(|e| {
            let mut e = e.borrow_mut();
            let now = now_of(&v);
            let mut actions = Vec::new();
            for r in v.get("results").as_arr() {
                actions.extend(e.feed(r, now));
            }
            obj(vec![("actions", Value::Arr(actions)), ("running", e.running().into()), ("snapshot", e.snapshot(now))])
        }),
        "scan.stop" => ENGINE.with(|e| {
            let mut e = e.borrow_mut();
            let now = now_of(&v);
            let ids = e.stop(now);
            obj(vec![("cancel", Value::Arr(ids.into_iter().map(Value::from).collect())), ("snapshot", e.snapshot(now))])
        }),
        "scan.snapshot" => ENGINE.with(|e| e.borrow().snapshot(now_of(&v))),
        "scan.importV030" => engine::import_v030(v.get("saved")),
        #[cfg(feature = "topology")]
        "topo.build" => topo::to_value(&topo::build(&scans_of(&v), cols_of(&v))),
        #[cfg(feature = "topology")]
        "topo.view" => {
            let m = topo::build(&scans_of(&v), cols_of(&v));
            let svg = topo::svg(&m, &topo::DrawOptions {
                dark: v.get("dark").truthy(),
                selected: v.get("selected").as_str(),
                show_inferred: v.get("showInferred").truthy(),
                labels_by_name: v.get("labels").as_str() != Some("ip"),
                interactive: !v.get("export").truthy(),
                title: v.get("title").str_or("Network topology"),
                marks: v.get("marks").as_arr().iter().filter_map(|m| Some((m.get("ip").opt_str()?, m.get("kind").opt_str()?))).collect(),
            });
            obj(vec![("model", topo::to_value(&m)), ("svg", svg.into())])
        }
        #[cfg(feature = "topology")]
        "topo.details" => {
            let m = topo::build(&scans_of(&v), cols_of(&v));
            topo::details(&m, v.get("id").str_or("")).unwrap_or(Value::Null)
        }
        #[cfg(feature = "topology")]
        "topo.html" => {
            let m = topo::build(&scans_of(&v), cols_of(&v));
            obj(vec![(
                "html",
                topo::html(&m, v.get("title").str_or("Network topology"), v.get("generated").str_or(""), v.get("source").str_or("Network Discovery results"), v.get("dark").truthy()).into(),
            )])
        }
        #[cfg(feature = "topology")]
        "topo.exportJson" => {
            let f = topo::snapshot_file(&scans_of(&v), v.get("name").str_or("Network topology"), v.get("createdAt").as_i64().unwrap_or(0), v.get("appVersion").str_or(""), VERSION, cols_of(&v));
            obj(vec![("text", f.to_json_pretty().into())])
        }
        #[cfg(feature = "topology")]
        "topo.compare" => compare::compare(v.get("before").as_arr(), v.get("after").as_arr()),
        #[cfg(feature = "topology")]
        "topo.import" => match topo::read_snapshot(v.get("text").str_or("")) {
            Ok(s) => obj(vec![("ok", true.into()), ("snapshot", s)]),
            Err(msg) => obj(vec![("ok", false.into()), ("message", msg.into())]),
        },
        _ if op.starts_with("diag.") => match diag::call(op, &v) {
            Some(x) => x,
            None => return Err(format!("unknown operation {op}")),
        },
        _ if op.starts_with("rm.") => match remote::call(op, &v) {
            Some(x) => x,
            None => return Err(format!("unknown operation {op}")),
        },
        _ if op.starts_with("svc.") => match svc::call(op, &v) {
            Some(x) => x,
            None => return Err(format!("unknown operation {op}")),
        },
        _ if op.starts_with("term.") => match term::call(op, &v) {
            Some(x) => x,
            None => return Err(format!("unknown operation {op}")),
        },
        _ if op.starts_with("inv.") => match inventory::call(op, &v, now_of(&v), VERSION) {
            Some(x) => x,
            None => return Err(format!("unknown operation {op}")),
        },
        _ => return Err(format!("unknown operation {op}")),
    };
    Ok(out)
}

// ---------------------------------------------------------------------------
// WebAssembly exports
// ---------------------------------------------------------------------------

/// Packed crate version (see [`VERSION_PACKED`]).
#[no_mangle]
pub extern "C" fn na_version() -> u32 {
    VERSION_PACKED
}

#[no_mangle]
pub extern "C" fn na_abi() -> u32 {
    ABI_VERSION
}

/// Allocate `len` bytes for input. Free with `na_free`.
#[no_mangle]
pub extern "C" fn na_alloc(len: u32) -> *mut u8 {
    let mut v: Vec<u8> = Vec::with_capacity(len.max(1) as usize);
    let p = v.as_mut_ptr();
    core::mem::forget(v);
    p
}

/// Free memory from `na_alloc`.
///
/// # Safety
/// `ptr` and `len` must come from one `na_alloc` call.
#[no_mangle]
pub unsafe extern "C" fn na_free(ptr: *mut u8, len: u32) {
    if !ptr.is_null() {
        drop(Vec::from_raw_parts(ptr, 0, len.max(1) as usize));
    }
}

/// Run an operation. Returns 0 on success or 1 on error; either way the JSON
/// answer is at `na_result_ptr` for `na_result_len` bytes.
///
/// # Safety
/// The pointers must point at `op_len` and `in_len` readable bytes.
#[no_mangle]
pub unsafe extern "C" fn na_call(op_ptr: *const u8, op_len: u32, in_ptr: *const u8, in_len: u32) -> u32 {
    let op = core::slice::from_raw_parts(op_ptr, op_len as usize);
    let input = if in_len == 0 { &[][..] } else { core::slice::from_raw_parts(in_ptr, in_len as usize) };
    let (status, text) = match (core::str::from_utf8(op), core::str::from_utf8(input)) {
        (Ok(op), Ok(input)) => match call(op, input) {
            Ok(v) => (0, v.to_json()),
            Err(e) => (1, obj(vec![("error", e.into())]).to_json()),
        },
        _ => (1, r#"{"error":"input is not UTF-8"}"#.to_string()),
    };
    RESULT.with(|r| *r.borrow_mut() = text.into_bytes());
    status
}

#[no_mangle]
pub extern "C" fn na_result_ptr() -> *const u8 {
    RESULT.with(|r| r.borrow().as_ptr())
}

#[no_mangle]
pub extern "C" fn na_result_len() -> u32 {
    RESULT.with(|r| r.borrow().len() as u32)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn version_matches_cargo() {
        assert_eq!(VERSION_PACKED, 9 << 8);
        assert_eq!(na_version(), VERSION_PACKED);
        assert_eq!(VERSION, "0.9.0");
    }

    #[test]
    fn rfc1071_example() {
        assert_eq!(internet_checksum(&[0x00, 0x01, 0xf2, 0x03, 0xf4, 0xf5, 0xf6, 0xf7]), 0x220d);
        assert_eq!(internet_checksum(&[]), 0xffff);
    }

    #[test]
    fn crc32_check_value() {
        assert_eq!(crc32(b"123456789"), 0xcbf4_3926);
    }

    #[test]
    fn selftest_passes() {
        let s = selftest();
        assert_eq!(s.get("passed").as_u32(), s.get("total").as_u32());
    }

    fn abi(op: &str, input: &str) -> (u32, String) {
        unsafe {
            let st = na_call(op.as_ptr(), op.len() as u32, input.as_ptr(), input.len() as u32);
            let out = core::slice::from_raw_parts(na_result_ptr(), na_result_len() as usize);
            (st, String::from_utf8(out.to_vec()).unwrap())
        }
    }

    #[test]
    fn abi_round_trip() {
        let (st, out) = abi("range.check", r#"{"text":"192.168.1.0/24"}"#);
        assert_eq!(st, 0);
        assert!(out.contains(r#""description":"254 addresses: 192.168.1.1 to 192.168.1.254""#), "{out}");
        let (st, out) = abi("range.check", r#"{"text":"8.8.8.8"}"#);
        assert_eq!(st, 0);
        assert!(out.contains(r#""code":"public""#));
        let (st, out) = abi("nope", "{}");
        assert_eq!(st, 1);
        assert!(out.contains("unknown operation"));
        let (st, _) = abi("core.info", "{");
        assert_eq!(st, 1);
        let p = na_alloc(16);
        unsafe { na_free(p, 16) };
    }

    #[test]
    fn scan_through_the_abi() {
        let (st, out) = abi("scan.start", r#"{"range":"127.0.0.1","now":5,"network":{"interface":"lo","ipv4":"127.0.0.1"},"host":{"kind":"agent","icmp":"ping"},"options":{"mdns":false}}"#);
        assert_eq!(st, 0, "{out}");
        let v = json::parse(&out).unwrap();
        let a = &v.get("actions").as_arr()[0];
        assert_eq!(a.get("kind").as_str(), Some("reach"));
        let id = a.get("id").as_u32().unwrap();
        let (_, out) = abi("scan.feed", &format!(r#"{{"now":9,"results":[{{"id":{id},"ok":true,"step":0,"rttMs":1,"detail":"ping"}}]}}"#));
        let v = json::parse(&out).unwrap();
        assert!(v.get("running").truthy(), "names phase follows");
        let (_, out) = abi("scan.stop", r#"{"now":10}"#);
        assert!(out.contains(r#""phase":"cancelled""#));
        assert!(out.contains("ICMP echo (system ping command)"));
    }
}
