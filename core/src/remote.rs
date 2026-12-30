//! Remote Administration (module 5, v0.8.0): everything about SSH work that
//! is not the encrypted connection itself. The hosts (the Android app with an
//! SSH library, or the computer agent with the computer's own ssh and sftp
//! programs) connect, check the host key against the one trusted, and run what
//! the page asks. This module checks a saved host before anything connects,
//! spots commands that delete, stop, restart or change something (those ask
//! first), writes the system information command and reads its answer,
//! reads file lists, and writes and reads the export files.
//!
//! Hosts are strictly on the local network, like every other module: a saved
//! host's address must be private, link-local or loopback.

use std::fmt::Write;

use crate::ipv4;
use crate::json::{obj, parse, Value};

pub const HOSTS_FORMAT: &str = "netadmin-remote-hosts";
pub const MAX_NAME: usize = 60;
pub const MAX_USER: usize = 32;
pub const MAX_COMMAND: usize = 2000;

// ------------------------------------------------------------ host checks

fn user_ok(u: &str) -> bool {
    !u.is_empty() && u.len() <= MAX_USER && !u.starts_with('-') && u.chars().all(|c| c.is_ascii_alphanumeric() || "._-@$\\".contains(c))
}

/// Check a host's details before it is saved or connected to.
/// {name, address, port, user, login} -> {ok, errors: [{field, message}], host}
pub fn check(h: &Value) -> Value {
    let mut errors: Vec<Value> = Vec::new();
    let mut err = |field: &str, message: &str| errors.push(obj(vec![("field", field.into()), ("message", message.into())]));
    let name = h.get("name").str_or("").trim().to_string();
    if name.is_empty() {
        err("name", "Give the host a name, for example NAS.");
    } else if name.chars().count() > MAX_NAME {
        err("name", "Use a name of 60 characters or fewer.");
    }
    let address = h.get("address").str_or("").trim().to_string();
    match ipv4::parse_ipv4(&address) {
        None if address.is_empty() => err("address", "Enter the host's IP address, for example 192.168.1.31."),
        None => err("address", "Enter an IPv4 address, for example 192.168.1.31. Names are not used, so the address you trust is the one you connect to."),
        Some(a) if !ipv4::is_local(a) => err("address", "Only devices on your local network: private (10.x, 172.16 to 31.x, 192.168.x), link-local or loopback addresses."),
        Some(_) => {}
    }
    let port_text = match h.get("port") {
        Value::Num(n) => format!("{}", *n as i64),
        v => v.str_or("").trim().to_string(),
    };
    let port = port_text.parse::<u32>().ok().filter(|p| (1..=65535).contains(p));
    if port.is_none() {
        err("port", "Use a port from 1 to 65535. SSH is usually 22.");
    }
    let user = h.get("user").str_or("").trim().to_string();
    if !user_ok(&user) {
        err("user", "Enter the user name on the host: letters, digits and . _ - only, 32 characters at most.");
    }
    let login = h.get("login").str_or("password");
    if !["password", "key", "agentKeys"].contains(&login) {
        err("login", "Pick how to log in.");
    }
    let ok = errors.is_empty();
    obj(vec![
        ("ok", ok.into()),
        ("errors", Value::Arr(errors)),
        ("host", obj(vec![("name", name.into()), ("address", address.into()), ("port", port.unwrap_or(22).into()), ("user", user.into()), ("login", login.into())])),
    ])
}

// ---------------------------------------------------------- risky commands

/// Programs that change the host whatever their arguments.
const CHANGERS: [(&str, &str); 44] = [
    ("rm", "deletes files"), ("rmdir", "deletes folders"), ("unlink", "deletes files"), ("shred", "destroys files"), ("mv", "moves or renames files"),
    ("dd", "writes to disks or files"), ("truncate", "empties files"), ("wipefs", "erases disk signatures"), ("fdisk", "changes disk partitions"),
    ("parted", "changes disk partitions"), ("sfdisk", "changes disk partitions"), ("mkswap", "formats a disk"), ("mount", "mounts disks"), ("umount", "unmounts disks"),
    ("shutdown", "shuts the host down"), ("reboot", "restarts the host"), ("poweroff", "turns the host off"), ("halt", "stops the host"), ("init", "changes the run level"),
    ("telinit", "changes the run level"), ("kill", "stops programs"), ("killall", "stops programs"), ("pkill", "stops programs"), ("chmod", "changes permissions"),
    ("chown", "changes owners"), ("chgrp", "changes groups"), ("userdel", "deletes a user"), ("useradd", "adds a user"), ("usermod", "changes a user"),
    ("groupdel", "deletes a group"), ("passwd", "changes a password"), ("chpasswd", "changes passwords"), ("apt", "installs or removes software"),
    ("apt-get", "installs or removes software"), ("dpkg", "installs or removes software"), ("dnf", "installs or removes software"), ("yum", "installs or removes software"),
    ("rpm", "installs or removes software"), ("pacman", "installs or removes software"), ("zypper", "installs or removes software"), ("snap", "installs or removes software"),
    ("iptables", "changes the firewall"), ("nft", "changes the firewall"), ("ufw", "changes the firewall"),
];
/// Programs whose sub-command decides: (program, sub-commands that change something, reason).
const SUBCOMMANDS: [(&str, &[&str], &str); 6] = [
    ("systemctl", &["start", "stop", "restart", "reload", "try-restart", "reload-or-restart", "enable", "disable", "mask", "unmask", "kill", "isolate", "poweroff", "reboot", "halt", "suspend", "hibernate", "daemon-reload", "set-default", "edit", "reset-failed"], "starts, stops or changes a service"),
    ("service", &["start", "stop", "restart", "reload", "force-reload"], "starts, stops or restarts a service"),
    ("docker", &["rm", "rmi", "stop", "kill", "restart", "start", "prune", "down", "up", "pull", "run", "exec", "update", "rename", "volume", "network", "system", "compose"], "changes containers"),
    ("crontab", &["-r", "-e", "-"], "changes scheduled jobs"),
    ("git", &["push", "reset", "clean", "checkout", "pull", "merge", "rebase", "commit", "stash"], "changes a repository"),
    ("ip", &["add", "del", "delete", "flush", "set", "change", "replace"], "changes network settings"),
];

fn first_word(cmd: &str) -> (String, Vec<String>) {
    let mut words: Vec<String> = cmd.split_whitespace().map(|w| w.trim_matches(|c| c == '(' || c == ')' || c == '{' || c == '}').to_string()).filter(|w| !w.is_empty()).collect();
    // Skip wrappers and VAR=value prefixes: sudo, doas, env, nohup, nice, time, exec, command, xargs (and their flags).
    loop {
        let Some(w) = words.first().cloned() else { return (String::new(), words) };
        let base = w.rsplit('/').next().unwrap_or(&w).to_string();
        if ["sudo", "doas", "env", "nohup", "nice", "ionice", "time", "exec", "command", "xargs", "busybox", "stdbuf", "timeout", "watch"].contains(&base.as_str())
            || (w.contains('=') && !w.starts_with('='))
            || (w.starts_with('-') && !words.is_empty() && base != w)
        {
            words.remove(0);
            while words.first().map(|x| x.starts_with('-')).unwrap_or(false) {
                let flag = words.remove(0);
                // flags of sudo/timeout/nice that take a value
                if ["-u", "-g", "-n", "-c", "-s", "-k"].contains(&flag.as_str()) && words.first().map(|x| !x.starts_with('-')).unwrap_or(false) && base != "sudo" {
                    words.remove(0);
                }
                if base == "sudo" && ["-u", "-g", "-p", "-C", "-h", "-U"].contains(&flag.as_str()) && !words.is_empty() {
                    words.remove(0);
                }
            }
            if base == "timeout" && words.first().map(|x| x.chars().next().map(|c| c.is_ascii_digit()).unwrap_or(false)).unwrap_or(false) {
                words.remove(0);
            }
            continue;
        }
        words.remove(0);
        return (base, words);
    }
}

/// Writes to a file other than /dev/null (">" or ">>"), outside quotes.
fn redirects_to_file(cmd: &str) -> bool {
    let b = cmd.as_bytes();
    let (mut sq, mut dq) = (false, false);
    let mut i = 0;
    while i < b.len() {
        let c = b[i];
        match c {
            b'\'' if !dq => sq = !sq,
            b'"' if !sq => dq = !dq,
            b'>' if !sq && !dq => {
                let mut j = i + 1;
                if j < b.len() && (b[j] == b'>' || b[j] == b'|') {
                    j += 1;
                }
                if j < b.len() && b[j] == b'&' {
                    i = j + 1; // 2>&1
                    continue;
                }
                while j < b.len() && b[j] == b' ' {
                    j += 1;
                }
                let rest = &cmd[j..];
                let target: String = rest.chars().take_while(|c| !c.is_whitespace() && *c != ';' && *c != '&' && *c != '|').collect();
                if target != "/dev/null" && !target.is_empty() {
                    return true;
                }
                i = j;
                continue;
            }
            _ => {}
        }
        i += 1;
    }
    false
}

/// Split a command line into simple commands at ; && || | & and newlines (outside quotes).
fn split_commands(cmd: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut cur = String::new();
    let (mut sq, mut dq) = (false, false);
    let chars: Vec<char> = cmd.chars().collect();
    let mut i = 0;
    while i < chars.len() {
        let c = chars[i];
        if c == '\'' && !dq {
            sq = !sq;
        } else if c == '"' && !sq {
            dq = !dq;
        }
        let splits = !sq && !dq && (c == ';' || c == '\n' || c == '|' || (c == '&' && !(i > 0 && chars[i - 1] == '>') && !(i + 1 < chars.len() && chars[i + 1] == '>')));
        if splits {
            out.push(std::mem::take(&mut cur));
        } else if !sq && !dq && c == '$' && i + 1 < chars.len() && chars[i + 1] == '(' {
            // $( ... ): treat the inside as its own command too
            out.push(std::mem::take(&mut cur));
            i += 1;
        } else if !sq && !dq && c == '`' {
            out.push(std::mem::take(&mut cur));
        } else {
            cur.push(c);
        }
        i += 1;
    }
    out.push(cur);
    out.into_iter().map(|s| s.trim().to_string()).filter(|s| !s.is_empty()).collect()
}

/// Does running this command delete, stop, restart or change something? -> Some(reason)
pub fn risk(cmd: &str) -> Option<String> {
    if redirects_to_file(cmd) {
        return Some("writes to a file".into());
    }
    for part in split_commands(cmd) {
        let (prog, args) = first_word(&part);
        let a: Vec<&str> = args.iter().map(|s| s.as_str()).collect();
        if let Some((_, why)) = CHANGERS.iter().find(|(p, _)| *p == prog || (prog.starts_with("mkfs") && *p == "dd")) {
            if prog.starts_with("mkfs") {
                return Some("formats a disk".into());
            }
            // read-only uses of a few programs
            if prog == "apt" && a.first().map(|x| ["list", "show", "search", "policy"].contains(x)).unwrap_or(false) {
                continue;
            }
            if (prog == "mount" && a.is_empty()) || (prog == "ip") {
                continue;
            }
            if prog == "dpkg" && a.first().map(|x| ["-l", "-L", "-s", "--list", "--status"].contains(x)).unwrap_or(false) {
                continue;
            }
            if prog == "rpm" && a.first().map(|x| x.starts_with("-q")).unwrap_or(false) {
                continue;
            }
            if prog == "kill" && a.first().map(|x| *x == "-l" || *x == "-0").unwrap_or(false) {
                continue;
            }
            if prog == "iptables" && a.iter().any(|x| ["-L", "-S", "--list"].contains(x)) && !a.iter().any(|x| ["-A", "-D", "-I", "-F", "-X", "-P", "-R", "-N"].contains(x)) {
                continue;
            }
            if prog == "ufw" && a.first().map(|x| *x == "status").unwrap_or(false) {
                continue;
            }
            if prog == "snap" && a.first().map(|x| ["list", "info", "find"].contains(x)).unwrap_or(false) {
                continue;
            }
            return Some(format!("{why} ({prog})"));
        }
        if prog.starts_with("mkfs") {
            return Some("formats a disk".into());
        }
        if let Some((_, subs, why)) = SUBCOMMANDS.iter().find(|(p, _, _)| *p == prog) {
            if prog == "ip" {
                if a.iter().any(|x| subs.contains(x)) {
                    return Some(format!("{why} (ip)"));
                }
                continue;
            }
            if prog == "crontab" {
                if a.iter().any(|x| subs.contains(x)) {
                    return Some(format!("{why} (crontab)"));
                }
                continue;
            }
            let sub = a.iter().find(|x| !x.starts_with('-')).copied().unwrap_or("");
            if subs.contains(&sub) || (prog == "service" && a.get(1).map(|x| subs.contains(x)).unwrap_or(false)) {
                return Some(format!("{why} ({prog} {})", if prog == "service" { a.get(1).copied().unwrap_or("") } else { sub }));
            }
            continue;
        }
        if prog == "sed" && a.iter().any(|x| x.starts_with("-i") || *x == "--in-place") {
            return Some("edits files (sed -i)".into());
        }
        if prog == "tee" {
            return Some("writes to a file (tee)".into());
        }
        if prog == "find" && a.iter().any(|x| *x == "-delete" || *x == "-exec" || *x == "-execdir" || *x == "-ok") {
            return Some("can delete or change the files it finds (find)".into());
        }
        if prog == "cp" || prog == "install" || prog == "ln" || prog == "rsync" || prog == "scp" || prog == "tar" && a.iter().any(|x| x.contains('x')) {
            return Some(format!("writes or replaces files ({prog})"));
        }
        if prog == "su" || (part.split_whitespace().next() == Some("sudo") && (args.is_empty() || part.split_whitespace().nth(1).map(|f| f == "-i" || f == "-s").unwrap_or(false))) {
            return Some("opens a shell as another user (su or sudo)".into());
        }
        if prog == "sh" || prog == "bash" || prog == "zsh" || prog == "dash" || prog == "python3" || prog == "python" || prog == "perl" || prog == "eval" || prog == "source" || prog == "." {
            return Some(format!("runs a script that could change anything ({prog})"));
        }
    }
    None
}

// ------------------------------------------------------ system information

/// The command the host runs to report its system. Read-only: it only prints files and runs read-only programs.
pub const SYSINFO_COMMAND: &str = "echo @@os; cat /etc/os-release 2>/dev/null; echo @@uname; uname -snrm 2>/dev/null; echo @@uptime; cat /proc/uptime 2>/dev/null; \
echo @@cpu; grep -m 64 -E '^(model name|processor|Hardware|Model|cpu model)' /proc/cpuinfo 2>/dev/null; echo @@nproc; nproc 2>/dev/null; \
echo @@load; cat /proc/loadavg 2>/dev/null; echo @@mem; head -n 24 /proc/meminfo 2>/dev/null; echo @@df; df -P -k 2>/dev/null; \
echo @@temp; cat /sys/class/thermal/thermal_zone*/temp 2>/dev/null | head -n 4; echo @@end";

fn sections(text: &str) -> Vec<(String, Vec<String>)> {
    let mut out: Vec<(String, Vec<String>)> = Vec::new();
    for line in text.lines() {
        let l = line.trim_end_matches('\r');
        if let Some(k) = l.strip_prefix("@@") {
            if k.chars().all(|c| c.is_ascii_lowercase()) && !k.is_empty() {
                out.push((k.to_string(), Vec::new()));
                continue;
            }
        }
        if let Some(last) = out.last_mut() {
            last.1.push(l.to_string());
        }
    }
    out
}

/// Bytes as the host's tools show sizes (powers of 1024): 812 B, 2.4 KB, 3.1 GB.
pub fn size(bytes: f64) -> String {
    const U: [&str; 6] = ["B", "KB", "MB", "GB", "TB", "PB"];
    let mut v = bytes.max(0.0);
    let mut i = 0;
    while v >= 1024.0 && i < U.len() - 1 {
        v /= 1024.0;
        i += 1;
    }
    if v.round() >= 1024.0 && i > 0 && i < U.len() - 1 {
        v /= 1024.0;
        i += 1;
    }
    if i == 0 {
        format!("{} B", v as u64)
    } else if v < 10.0 {
        format!("{:.1} {}", v, U[i])
    } else {
        format!("{} {}", v.round() as u64, U[i])
    }
}

fn duration(secs: f64) -> String {
    let s = secs.max(0.0) as u64;
    let (d, h, m) = (s / 86400, (s % 86400) / 3600, (s % 3600) / 60);
    let pl = |n: u64, w: &str| format!("{n} {w}{}", if n == 1 { "" } else { "s" });
    if d > 0 {
        format!("{}, {}", pl(d, "day"), pl(h, "hour"))
    } else if h > 0 {
        format!("{}, {}", pl(h, "hour"), pl(m, "minute"))
    } else {
        pl(m.max(if s > 0 { 1 } else { 0 }), "minute")
    }
}

fn row(label: &str, value: Option<String>, source: &str, pct: Option<u32>) -> Value {
    let mut r = obj(vec![("label", label.into()), ("value", value.map(Value::from).unwrap_or(Value::Null)), ("source", source.into())]);
    if let Some(p) = pct {
        r.set("pct", p.into());
    }
    r
}

fn unavailable(label: &str, note: &str) -> Value {
    obj(vec![("label", label.into()), ("value", Value::Null), ("note", note.into())])
}

/// Read the answer of SYSINFO_COMMAND into sections of rows. Nothing is
/// guessed: a value the host did not print is Unavailable, with the reason.
pub fn sysinfo(text: &str) -> Value {
    let s = sections(text);
    let get = |k: &str| s.iter().find(|(n, _)| n == k).map(|(_, l)| l.clone()).unwrap_or_default();
    let complete = s.iter().any(|(n, _)| n == "end");
    let mut out = Vec::new();

    // System
    let os = get("os");
    let pretty = os.iter().find_map(|l| l.strip_prefix("PRETTY_NAME=")).map(|v| v.trim_matches('"').to_string()).filter(|v| !v.is_empty());
    let uname: Vec<String> = get("uname").first().map(|l| l.split_whitespace().map(String::from).collect()).unwrap_or_default();
    let hostname = uname.get(1).cloned();
    let kernel = if uname.len() >= 4 { Some(format!("{} {} {}", uname[0], uname[2], uname[3])) } else { None };
    let up = get("uptime").first().and_then(|l| l.split_whitespace().next().and_then(|x| x.parse::<f64>().ok()));
    let os_value = pretty.or_else(|| uname.first().cloned());
    out.push(obj(vec![
        ("title", "System".into()),
        ("rows", Value::Arr(vec![
            if os_value.is_some() { row("Operating system", os_value, "/etc/os-release", None) } else { unavailable("Operating system", "Not reported by this host") },
            if hostname.is_some() { row("Host name", hostname, "uname -n", None) } else { unavailable("Host name", "Not reported by this host") },
            if kernel.is_some() { row("Kernel", kernel, "uname -srm", None) } else { unavailable("Kernel", "Not reported by this host") },
            match up { Some(u) => row("Uptime", Some(duration(u)), "/proc/uptime", None), None => unavailable("Uptime", "Not reported by this host") },
        ])),
    ]));

    // CPU
    let cpu = get("cpu");
    let model = cpu.iter().find_map(|l| {
        let (k, v) = l.split_once(':')?;
        let k = k.trim();
        (k == "model name" || k == "Hardware" || k == "Model" || k == "cpu model").then(|| v.trim().to_string())
    }).filter(|v| !v.is_empty());
    let procs = cpu.iter().filter(|l| l.split(':').next().map(|k| k.trim() == "processor").unwrap_or(false)).count();
    let nproc = get("nproc").first().and_then(|l| l.trim().parse::<u32>().ok()).or(if procs > 0 { Some(procs as u32) } else { None });
    let load: Vec<String> = get("load").first().map(|l| l.split_whitespace().take(3).map(String::from).collect()).unwrap_or_default();
    out.push(obj(vec![
        ("title", "CPU".into()),
        ("rows", Value::Arr(vec![
            if model.is_some() { row("Model", model, "/proc/cpuinfo", None) } else { unavailable("Model", "Not reported by this host") },
            match nproc { Some(n) => row("Cores", Some(n.to_string()), "nproc", None), None => unavailable("Cores", "Not reported by this host") },
            if load.len() == 3 { row("Load", Some(format!("{}, {}, {} (1, 5, 15 min)", load[0], load[1], load[2])), "/proc/loadavg", None) } else { unavailable("Load", "Not reported by this host") },
        ])),
    ]));

    // Memory
    let mem = get("mem");
    let kb = |name: &str| mem.iter().find_map(|l| l.strip_prefix(name).and_then(|r| r.trim_start_matches(':').split_whitespace().next()).and_then(|x| x.parse::<f64>().ok()));
    let mut mrows = Vec::new();
    match (kb("MemTotal"), kb("MemAvailable").or_else(|| Some(kb("MemFree")? + kb("Buffers").unwrap_or(0.0) + kb("Cached").unwrap_or(0.0)))) {
        (Some(t), Some(a)) if t > 0.0 => {
            let used = (t - a).max(0.0);
            let pct = (used / t * 100.0).round() as u32;
            mrows.push(row("Used", Some(format!("{} of {} ({}%)", size(used * 1024.0), size(t * 1024.0), pct)), "/proc/meminfo", Some(pct)));
        }
        _ => mrows.push(unavailable("Used", "Not reported by this host")),
    }
    match (kb("SwapTotal"), kb("SwapFree")) {
        (Some(t), Some(f)) if t > 0.0 => {
            let used = (t - f).max(0.0);
            let pct = (used / t * 100.0).round() as u32;
            mrows.push(row("Swap", Some(format!("{} of {} ({}%)", size(used * 1024.0), size(t * 1024.0), pct)), "/proc/meminfo", Some(pct)));
        }
        (Some(_), Some(_)) => mrows.push(row("Swap", Some("None set up".into()), "/proc/meminfo", None)),
        _ => {}
    }
    out.push(obj(vec![("title", "Memory".into()), ("rows", Value::Arr(mrows))]));

    // Disks
    let mut drows = Vec::new();
    for l in get("df").iter().skip(1) {
        let f: Vec<&str> = l.split_whitespace().collect();
        if f.len() < 6 {
            continue;
        }
        let fs = f[0];
        let mount = f[5..].join(" ");
        let skip_fs = ["tmpfs", "devtmpfs", "udev", "overlay", "none", "squashfs", "efivarfs", "shm", "run", "cgroup", "cgroup2", "proc", "sysfs"];
        if skip_fs.contains(&fs) || ["/dev", "/run", "/sys", "/proc", "/snap", "/boot/efi"].iter().any(|p| mount == *p || mount.starts_with(&format!("{p}/"))) {
            continue;
        }
        let (Ok(total), Ok(used)) = (f[1].parse::<f64>(), f[2].parse::<f64>()) else { continue };
        if total <= 0.0 {
            continue;
        }
        let pct = (used / total * 100.0).round().min(100.0) as u32;
        drows.push(row(&mount, Some(format!("{} of {} ({}%)", size(used * 1024.0), size(total * 1024.0), pct)), "df -P", Some(pct)));
        if drows.len() >= 12 {
            break;
        }
    }
    if drows.is_empty() {
        drows.push(unavailable("Disks", "Not reported by this host"));
    }
    out.push(obj(vec![("title", "Disks".into()), ("rows", Value::Arr(drows))]));

    // Temperature
    let temps: Vec<f64> = get("temp").iter().filter_map(|l| l.trim().parse::<f64>().ok()).filter(|t| *t > -50_000.0 && *t < 150_000.0).collect();
    let trow = match temps.iter().cloned().fold(None, |m: Option<f64>, t| Some(m.map_or(t, |m| m.max(t)))) {
        Some(t) => row("Highest sensor", Some(format!("{:.0} °C", t / 1000.0)), "/sys/class/thermal", None),
        None => unavailable("CPU", "This host does not report it (no readings under /sys/class/thermal)"),
    };
    out.push(obj(vec![("title", "Temperature".into()), ("rows", Value::Arr(vec![trow]))]));

    let linux = !get("os").is_empty() || up.is_some();
    obj(vec![
        ("sections", Value::Arr(out)),
        ("complete", complete.into()),
        ("note", if linux { Value::Null } else { "This host did not answer the usual Linux commands (it may be Windows or another system), so most values are Unavailable.".into() }),
    ])
}

// -------------------------------------------------------------- file lists

/// One `ls -l` style line (OpenSSH's SFTP long names, or the sftp program's
/// "ls -l"): mode, links, owner, group, size, month, day, time or year, name.
pub fn ls_line(line: &str) -> Option<Value> {
    let l = line.trim_end_matches(['\r', '\n']);
    let mut rest = l.trim_start();
    let mut f: Vec<&str> = Vec::new();
    for _ in 0..8 {
        let t = rest.trim_start();
        let end = t.find(char::is_whitespace)?;
        f.push(&t[..end]);
        rest = &t[end..];
    }
    let mut name = rest.strip_prefix(' ').unwrap_or(rest).trim_start().to_string();
    let mode = f[0];
    if mode.len() < 10 || !"-dlcbps".contains(&mode[..1]) {
        return None;
    }
    let mut target = Value::Null;
    if mode.starts_with('l') {
        if let Some((n, t)) = name.clone().split_once(" -> ") {
            name = n.to_string();
            target = t.into();
        }
    }
    // The sftp program prints the folder before each name when asked for a folder's list.
    if let Some(i) = name.rfind('/') {
        if i + 1 < name.len() {
            name = name[i + 1..].to_string();
        }
    }
    if name.is_empty() || name == "." || name == ".." {
        return None;
    }
    let bytes = f[4].parse::<f64>().ok();
    Some(obj(vec![
        ("name", name.into()),
        ("dir", mode.starts_with('d').into()),
        ("link", mode.starts_with('l').into()),
        ("target", target),
        ("mode", mode.into()),
        ("owner", f[2].into()),
        ("bytes", bytes.map(Value::from).unwrap_or(Value::Null)),
        ("size", bytes.map(|b| size(b).into()).unwrap_or(Value::Null)),
        ("date", format!("{} {} {}", f[5], f[6], f[7]).into()),
    ]))
}

/// A folder's list: folders first, then files, each by name.
pub fn ls(text: &str) -> Value {
    let mut items: Vec<Value> = text.lines().filter_map(ls_line).collect();
    items.sort_by(|a, b| {
        let (da, db) = (a.get("dir").truthy(), b.get("dir").truthy());
        db.cmp(&da).then_with(|| a.get("name").str_or("").to_lowercase().cmp(&b.get("name").str_or("").to_lowercase()))
    });
    obj(vec![("items", Value::Arr(items))])
}

/// Normalize a remote path: absolute, no "." or "..", no doubled slashes.
pub fn norm_path(p: &str) -> String {
    let mut parts: Vec<&str> = Vec::new();
    for s in p.split('/') {
        match s {
            "" | "." => {}
            ".." => {
                parts.pop();
            }
            x => parts.push(x),
        }
    }
    format!("/{}", parts.join("/"))
}

/// A file or folder name the user typed (new folder, rename): no slashes, not . or ..
pub fn name_ok(n: &str) -> bool {
    !n.is_empty() && n.len() <= 255 && n != "." && n != ".." && !n.contains('/') && !n.contains('\0') && !n.chars().any(|c| c.is_control())
}

// ----------------------------------------------------------------- exports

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

/// Only these fields of a host leave the device: never a password or a key.
fn public_host(h: &Value) -> Value {
    let mut o = obj(vec![
        ("name", h.get("name").clone()),
        ("address", h.get("address").clone()),
        ("port", h.get("port").clone()),
        ("user", h.get("user").clone()),
        ("login", h.get("login").clone()),
    ]);
    let k = h.get("hostKey");
    if k.is_obj() {
        o.set("hostKey", obj(vec![("type", k.get("type").clone()), ("sha256", k.get("sha256").clone()), ("trustedAt", k.get("trustedAt").clone())]));
    }
    o
}

pub fn export(v: &Value) -> String {
    let tz = v.get("tzOffsetMin").as_i64().unwrap_or(0);
    let when = |x: &Value| crate::inventory::iso(x.as_i64().unwrap_or(0), tz);
    let hosts = v.get("hosts").as_arr();
    let name_of = |id: &str| hosts.iter().find(|h| h.get("id").as_str() == Some(id)).map(|h| h.get("name").str_or("").to_string()).unwrap_or_else(|| "(deleted host)".into());
    let history = v.get("history").as_arr();
    match v.get("format").str_or("json") {
        "csv" => {
            let mut s = String::from("\u{feff}Time,Host,Address,What,Result,Duration (s),Details\r\n");
            for x in history {
                let id = x.get("hostId").str_or("");
                let addr = hosts.iter().find(|h| h.get("id").as_str() == Some(id)).map(|h| h.get("address").str_or("").to_string()).unwrap_or_default();
                let secs = x.get("ms").as_f64().map(|m| format!("{:.0}", m / 1000.0)).unwrap_or_default();
                let f = [when(x.get("at")), name_of(id), addr, x.get("what").str_or("").into(), x.get("result").str_or("").into(), secs, x.get("detail").str_or("").into()];
                s.push_str(&f.iter().map(|x| csv_field(x)).collect::<Vec<_>>().join(","));
                s.push_str("\r\n");
            }
            s
        }
        "html" => {
            let mut s = String::new();
            let _ = write!(s, r#"<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Remote Administration history</title><style>
body{{margin:0;padding:20px;background:#fff;color:#0b1220;font:17px/1.5 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}}h1{{font-size:26px;margin:0 0 4px}}.muted{{color:#334155}}
table{{border-collapse:collapse;width:100%;font-size:15px}}th,td{{text-align:left;padding:6px 8px;border-bottom:1px solid #94a3b8;vertical-align:top}}th{{background:#e2e8f0}}
@media (prefers-color-scheme: dark){{body{{background:#0b1220;color:#f1f5f9}}.muted{{color:#cbd5e1}}th{{background:#1e293b}}th,td{{border-color:#475569}}}}</style></head><body>"#);
            let _ = write!(s, "<h1>Remote Administration history</h1><p class=\"muted\">Generated {} by Network Administrator. {} entr{}. Command output is not kept, only what ran and its result. No passwords or keys.</p><table><tr><th>Time</th><th>Host</th><th>What</th><th>Result</th><th>Duration</th><th>Details</th></tr>",
                esc(v.get("generated").str_or("")), history.len(), if history.len() == 1 { "y" } else { "ies" });
            for x in history {
                let secs = x.get("ms").as_f64().map(|m| format!("{:.0} s", m / 1000.0)).unwrap_or_default();
                let _ = write!(s, "<tr><td>{}</td><td>{}</td><td>{}</td><td>{}</td><td>{}</td><td>{}</td></tr>", esc(&when(x.get("at"))), esc(&name_of(x.get("hostId").str_or(""))),
                    esc(x.get("what").str_or("")), esc(x.get("result").str_or("")), esc(&secs), esc(x.get("detail").str_or("")));
            }
            s.push_str("</table></body></html>\n");
            s
        }
        _ => obj(vec![
            ("format", HOSTS_FORMAT.into()),
            ("formatVersion", 1u32.into()),
            ("appVersion", v.get("appVersion").clone()),
            ("exportedAt", v.get("now").clone()),
            ("note", "Hosts only: no passwords and no private keys.".into()),
            ("hosts", Value::Arr(hosts.iter().map(public_host).collect())),
            ("commands", Value::Arr(v.get("commands").as_arr().iter().map(|c| obj(vec![("name", c.get("name").clone()), ("command", c.get("command").clone())])).collect())),
        ])
        .to_json_pretty(),
    }
}

/// Read a hosts file exported from this app: the hosts that pass the checks, and how many did not.
pub fn import(text: &str) -> Value {
    let Ok(v) = parse(text) else { return obj(vec![("ok", false.into()), ("message", "This is not a JSON file.".into())]) };
    if v.get("format").as_str() != Some(HOSTS_FORMAT) {
        return obj(vec![("ok", false.into()), ("message", "This is not a hosts file from Network Administrator.".into())]);
    }
    let mut hosts = Vec::new();
    let mut skipped = 0;
    for h in v.get("hosts").as_arr() {
        let c = check(h);
        if !c.get("ok").truthy() {
            skipped += 1;
            continue;
        }
        let mut x = c.get("host").clone();
        let k = h.get("hostKey");
        if k.get("sha256").as_str().map(|s| s.starts_with("SHA256:") && s.len() < 80).unwrap_or(false) && k.get("type").as_str().map(|t| t.len() < 40).unwrap_or(false) {
            x.set("hostKey", obj(vec![("type", k.get("type").clone()), ("sha256", k.get("sha256").clone()), ("trustedAt", k.get("trustedAt").clone())]));
        }
        hosts.push(x);
    }
    let commands: Vec<Value> = v.get("commands").as_arr().iter().filter(|c| {
        let n = c.get("name").str_or("").trim();
        let cmd = c.get("command").str_or("").trim();
        !n.is_empty() && n.chars().count() <= MAX_NAME && !cmd.is_empty() && cmd.len() <= MAX_COMMAND
    }).map(|c| obj(vec![("name", c.get("name").str_or("").trim().into()), ("command", c.get("command").str_or("").trim().into())])).collect();
    obj(vec![("ok", true.into()), ("hosts", Value::Arr(hosts)), ("commands", Value::Arr(commands)), ("skipped", (skipped as u32).into())])
}

/// Compare the key a host shows with the one trusted: "new", "same" or "changed".
pub fn key_state(trusted: &Value, shown: &Value) -> &'static str {
    match trusted.get("sha256").as_str() {
        None => "new",
        Some(t) if Some(t) == shown.get("sha256").as_str() && trusted.get("type").as_str() == shown.get("type").as_str() => "same",
        Some(_) => "changed",
    }
}

pub fn call(op: &str, v: &Value) -> Option<Value> {
    Some(match op {
        "rm.check" => check(v.get("host")),
        "rm.risk" => {
            let cmd = v.get("command").str_or("");
            match risk(cmd) {
                Some(why) => obj(vec![("asks", true.into()), ("reason", why.into())]),
                None => obj(vec![("asks", false.into())]),
            }
        }
        "rm.checkCommand" => {
            let n = v.get("name").str_or("").trim().to_string();
            let c = v.get("command").str_or("").trim().to_string();
            let mut errors = Vec::new();
            if n.is_empty() || n.chars().count() > MAX_NAME {
                errors.push(obj(vec![("field", "name".into()), ("message", "Give the command a name of 60 characters or fewer.".into())]));
            }
            if c.is_empty() || c.len() > MAX_COMMAND || c.contains('\0') {
                errors.push(obj(vec![("field", "command".into()), ("message", "Enter the command, 2000 characters at most.".into())]));
            }
            let r = risk(&c);
            obj(vec![("ok", errors.is_empty().into()), ("errors", Value::Arr(errors)), ("asks", r.is_some().into()), ("reason", r.map(Value::from).unwrap_or(Value::Null))])
        }
        "rm.sysinfoCommand" => obj(vec![("command", SYSINFO_COMMAND.into())]),
        "rm.sysinfo" => sysinfo(v.get("text").str_or("")),
        "rm.ls" => ls(v.get("text").str_or("")),
        "rm.path" => {
            let base = v.get("path").str_or("/");
            let p = match v.get("name").as_str() {
                Some("..") => norm_path(&format!("{base}/..")),
                Some(n) if name_ok(n) => norm_path(&format!("{base}/{n}")),
                Some(_) => return Some(obj(vec![("ok", false.into()), ("message", "Use a name without / and not . or ..".into())])),
                None => norm_path(base),
            };
            obj(vec![("ok", true.into()), ("path", p.into())])
        }
        "rm.nameOk" => obj(vec![("ok", name_ok(v.get("name").str_or("")).into())]),
        "rm.keyState" => obj(vec![("state", key_state(v.get("trusted"), v.get("shown")).into())]),
        "rm.export" => obj(vec![("text", export(v).into())]),
        "rm.import" => import(v.get("text").str_or("")),
        _ => return None,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn h(name: &str, address: &str, port: &str, user: &str) -> Value {
        obj(vec![("name", name.into()), ("address", address.into()), ("port", port.into()), ("user", user.into()), ("login", "password".into())])
    }

    #[test]
    fn host_checks() {
        assert!(check(&h("NAS", "192.168.1.31", "22", "admin")).get("ok").truthy());
        assert!(check(&h("Local", "127.0.0.1", "2222", "test.user")).get("ok").truthy());
        let bad = check(&h("", "8.8.8.8", "70000", "-oProxyCommand=x"));
        let fields: Vec<&str> = bad.get("errors").as_arr().iter().map(|e| e.get("field").str_or("")).collect();
        assert_eq!(fields, ["name", "address", "port", "user"]);
        assert!(!check(&h("x", "nas.lan", "22", "a")).get("ok").truthy(), "names are refused");
        assert!(!check(&h("x", "192.168.1.31", "22", "a b")).get("ok").truthy());
        assert_eq!(check(&h(" NAS ", " 10.0.0.2 ", " 22 ", "root")).get("host").get("address").as_str(), Some("10.0.0.2"));
    }

    #[test]
    fn risky_commands_ask_first() {
        for c in ["rm -rf /tmp/x", "sudo systemctl restart nginx", "sudo -u www-data rm a", "reboot", "/sbin/shutdown -h now", "apt-get install vim", "echo hi > /etc/motd",
            "cat a | tee b", "sed -i s/a/b/ f", "find / -name x -delete", "kill 123", "docker compose down", "service ssh restart", "mv a b", "chmod 777 x",
            "ls; rm x", "ls && reboot", "echo $(rm x)", "mkfs.ext4 /dev/sdb1", "dd if=/dev/zero of=/dev/sda", "ip addr add 10.0.0.9/24 dev eth0", "crontab -r", "VAR=1 rm x",
            "nohup reboot", "bash script.sh", "timeout 5 rm x", "cp a b", "sudo -i", "sh -c 'ls'"] {
            assert!(risk(c).is_some(), "{c} should ask first");
        }
        for c in ["df -h", "uptime", "who", "ss -tln", "ls -la /var/log", "cat /etc/os-release", "systemctl status nginx", "free -m", "journalctl -n 50 --no-pager",
            "grep -i error /var/log/syslog 2>/dev/null", "ip addr", "ip route", "docker ps", "apt list --upgradable", "tail -n 20 /var/log/syslog 2>&1", "mount",
            "dpkg -l", "systemctl is-active smbd", "echo 'rm -rf /'", "uname -a", "kill -l", "ufw status", "iptables -L -n", "top -bn1 | head -15", "du -sh /srv 2>/dev/null"] {
            assert!(risk(c).is_none(), "{c} should run without asking, got {:?}", risk(c));
        }
        assert_eq!(risk("sudo systemctl restart nginx").as_deref(), Some("starts, stops or changes a service (systemctl restart)"));
    }

    #[test]
    fn reads_system_information() {
        let text = "@@os\nPRETTY_NAME=\"Debian GNU/Linux 12 (bookworm)\"\nNAME=Debian\n@@uname\nLinux nas 6.1.0-28-amd64 x86_64\n@@uptime\n1050000.12 2000.0\n@@cpu\nprocessor\t: 0\nmodel name\t: Intel Celeron N5105 @ 2.00GHz\nprocessor\t: 1\n@@nproc\n4\n@@load\n0.08 0.12 0.10 1/200 999\n@@mem\nMemTotal:        7969000 kB\nMemFree:          500000 kB\nMemAvailable:    4700000 kB\nSwapTotal:       1048572 kB\nSwapFree:        1048572 kB\n@@df\nFilesystem     1024-blocks      Used Available Capacity Mounted on\n/dev/nvme0n1p2    60000000  18000000  38000000      33% /\ntmpfs              4000000         0   4000000       0% /dev/shm\n/dev/sda1       3800000000 2200000000 1400000000  61% /srv\n@@temp\n46000\n52000\n@@end\n";
        let s = sysinfo(text);
        assert!(s.get("complete").truthy());
        let secs = s.get("sections").as_arr();
        let v = |i: usize, j: usize| secs[i].get("rows").as_arr()[j].get("value").clone();
        assert_eq!(v(0, 0).as_str(), Some("Debian GNU/Linux 12 (bookworm)"));
        assert_eq!(v(0, 1).as_str(), Some("nas"));
        assert_eq!(v(0, 2).as_str(), Some("Linux 6.1.0-28-amd64 x86_64"));
        assert_eq!(v(0, 3).as_str(), Some("12 days, 3 hours"));
        assert_eq!(v(1, 0).as_str(), Some("Intel Celeron N5105 @ 2.00GHz"));
        assert_eq!(v(1, 1).as_str(), Some("4"));
        assert_eq!(v(2, 0).as_str(), Some("3.1 GB of 7.6 GB (41%)"));
        assert_eq!(v(2, 1).as_str(), Some("0 B of 1.0 GB (0%)"));
        let disks = secs[3].get("rows").as_arr();
        assert_eq!(disks.len(), 2, "tmpfs and /dev/shm are left out");
        assert_eq!(disks[1].get("label").as_str(), Some("/srv"));
        assert_eq!(disks[1].get("pct").as_u32(), Some(58));
        assert_eq!(v(4, 0).as_str(), Some("52 °C"));
        // A host that answered nothing (Windows cmd): everything Unavailable, with a note.
        let w = sysinfo("'echo' is not recognized\r\n");
        assert!(w.get("note").as_str().is_some());
        assert!(w.get("sections").as_arr()[0].get("rows").as_arr()[0].get("value").is_null());
    }

    #[test]
    fn reads_file_lists() {
        let text = "drwxr-xr-x    2 admin    admin        4096 Dec 29 23:04 backups\n-rw-r-----    1 admin    admin  1932735283 Nov  2 03:00 backup-old.tar.gz\n\
lrwxrwxrwx    1 admin    admin          11 Dec 20  2025 latest -> backups/x\n-rw-r--r--    1 admin    admin         812 Dec 30 08:55 my notes.txt\ndrwxr-xr-x    5 admin    admin        4096 Dec 30 08:55 .\n\
-rw-r--r--    ? admin admin 10 Jan  1 2026 /home/admin/media/a.txt\nsftp> ls -la\n";
        let items = ls(text).get("items").as_arr().to_vec();
        let names: Vec<&str> = items.iter().map(|x| x.get("name").str_or("")).collect();
        assert_eq!(names, ["backups", "a.txt", "backup-old.tar.gz", "latest", "my notes.txt"]);
        assert_eq!(items[2].get("size").as_str(), Some("1.8 GB"));
        assert_eq!(items[3].get("target").as_str(), Some("backups/x"));
        assert_eq!(norm_path("/home/admin/../root//./x"), "/home/root/x");
        assert_eq!(norm_path("/.."), "/");
        assert!(!name_ok("../x") && !name_ok("a/b") && name_ok("new folder"));
    }

    #[test]
    fn exports_leave_secrets_out_and_import_back() {
        let hosts = Value::Arr(vec![obj(vec![("id", "h1".into()), ("name", "NAS".into()), ("address", "192.168.1.31".into()), ("port", 22u32.into()), ("user", "admin".into()),
            ("login", "password".into()), ("password", "secret".into()), ("keyId", "k1".into()),
            ("hostKey", obj(vec![("type", "ED25519".into()), ("sha256", "SHA256:abc".into()), ("trustedAt", 5u32.into())]))])]);
        let history = Value::Arr(vec![obj(vec![("at", 0u32.into()), ("hostId", "h1".into()), ("what", "Terminal".into()), ("result", "Connected".into()), ("ms", 61000u32.into())])]);
        let v = obj(vec![("hosts", hosts.clone()), ("history", history.clone()), ("format", "json".into()), ("commands", Value::Arr(vec![obj(vec![("name", "Disk use".into()), ("command", "df -h".into())])]))]);
        let j = export(&v);
        assert!(!j.contains("secret") && !j.contains("k1") && !j.contains("\"id\""));
        let back = import(&j);
        assert!(back.get("ok").truthy());
        assert_eq!(back.get("hosts").as_arr()[0].get("hostKey").get("sha256").as_str(), Some("SHA256:abc"));
        assert_eq!(back.get("commands").as_arr().len(), 1);
        let csv = export(&obj(vec![("hosts", hosts.clone()), ("history", history.clone()), ("format", "csv".into())]));
        assert!(csv.contains("\"NAS\",\"192.168.1.31\",\"Terminal\",\"Connected\",\"61\""));
        let html = export(&obj(vec![("hosts", hosts), ("history", history), ("format", "html".into())]));
        assert!(html.contains("<td>NAS</td>") && !html.contains("<script"));
        assert!(!import("{}").get("ok").truthy());
    }

    #[test]
    fn host_key_states() {
        let t = obj(vec![("type", "ED25519".into()), ("sha256", "SHA256:a".into())]);
        assert_eq!(key_state(&Value::Null, &t), "new");
        assert_eq!(key_state(&t, &t), "same");
        assert_eq!(key_state(&t, &obj(vec![("type", "ED25519".into()), ("sha256", "SHA256:b".into())])), "changed");
        assert_eq!(key_state(&t, &obj(vec![("type", "RSA".into()), ("sha256", "SHA256:a".into())])), "changed");
    }
}
