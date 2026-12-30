//! The terminal screen for Remote Administration (v0.8.0): reads what an SSH
//! shell sends (text with VT100/xterm control sequences) into rows of
//! coloured text that the page draws, and turns the keys the user presses into
//! the bytes the shell expects. The host only passes bytes both ways.
//!
//! Covers what shells and the usual full-screen programs (top, less, nano,
//! htop) use: cursor moves, erase, insert and delete, scroll regions, the
//! alternate screen, 16 and 256 colours, bold and inverse, autowrap, and the
//! application cursor-keys mode. Unknown sequences are skipped.

use std::cell::RefCell;
use std::collections::HashMap;

use crate::json::{obj, Value};
use crate::wire::{b64_decode, b64_encode};

pub const MAX_COLS: usize = 300;
pub const MAX_ROWS: usize = 120;
pub const SCROLLBACK: usize = 1000;

#[derive(Clone, Copy, PartialEq, Debug)]
struct Attr {
    fg: i16, // -1 default, 0..255
    bg: i16,
    bold: bool,
    inverse: bool,
    underline: bool,
}
const PLAIN: Attr = Attr { fg: -1, bg: -1, bold: false, inverse: false, underline: false };

#[derive(Clone, Copy, PartialEq, Debug)]
struct Cell {
    ch: char,
    a: Attr,
}
const BLANK: Cell = Cell { ch: ' ', a: PLAIN };

#[derive(PartialEq)]
enum State {
    Ground,
    Esc,
    EscCharset,
    Csi,
    Osc,
    OscEsc,
}

pub struct Term {
    cols: usize,
    rows: usize,
    grid: Vec<Vec<Cell>>,
    saved_main: Option<(Vec<Vec<Cell>>, usize, usize)>,
    x: usize,
    y: usize,
    saved: (usize, usize, Attr),
    attr: Attr,
    wrap_next: bool,
    top: usize,
    bottom: usize,
    state: State,
    params: String,
    utf8: Vec<u8>,
    pub app_cursor: bool,
    pub cursor_visible: bool,
    autowrap: bool,
    /// Rows that scrolled off the top of the main screen since the last view.
    scrolled: Vec<Vec<Cell>>,
    pub title: String,
    osc: String,
}

impl Term {
    pub fn new(cols: usize, rows: usize) -> Term {
        let (cols, rows) = (cols.clamp(10, MAX_COLS), rows.clamp(4, MAX_ROWS));
        Term {
            cols,
            rows,
            grid: vec![vec![BLANK; cols]; rows],
            saved_main: None,
            x: 0,
            y: 0,
            saved: (0, 0, PLAIN),
            attr: PLAIN,
            wrap_next: false,
            top: 0,
            bottom: rows - 1,
            state: State::Ground,
            params: String::new(),
            utf8: Vec::new(),
            app_cursor: false,
            cursor_visible: true,
            autowrap: true,
            scrolled: Vec::new(),
            title: String::new(),
            osc: String::new(),
        }
    }

    pub fn resize(&mut self, cols: usize, rows: usize) {
        let (cols, rows) = (cols.clamp(10, MAX_COLS), rows.clamp(4, MAX_ROWS));
        // Keep the bottom rows (where the prompt is) when the screen gets shorter.
        while self.grid.len() > rows {
            let r = self.grid.remove(0);
            if self.saved_main.is_none() {
                self.push_scrollback(r);
            }
            self.y = self.y.saturating_sub(1);
        }
        while self.grid.len() < rows {
            self.grid.push(vec![BLANK; cols]);
        }
        for r in self.grid.iter_mut() {
            r.resize(cols, BLANK);
        }
        if let Some((g, _, _)) = self.saved_main.as_mut() {
            g.truncate(rows);
            while g.len() < rows {
                g.push(vec![BLANK; cols]);
            }
            for r in g.iter_mut() {
                r.resize(cols, BLANK);
            }
        }
        self.cols = cols;
        self.rows = rows;
        self.top = 0;
        self.bottom = rows - 1;
        self.x = self.x.min(cols - 1);
        self.y = self.y.min(rows - 1);
        self.wrap_next = false;
    }

    fn push_scrollback(&mut self, r: Vec<Cell>) {
        self.scrolled.push(r);
        if self.scrolled.len() > SCROLLBACK {
            let n = self.scrolled.len() - SCROLLBACK;
            self.scrolled.drain(..n);
        }
    }

    fn scroll_up(&mut self, n: usize) {
        for _ in 0..n {
            let r = self.grid.remove(self.top);
            if self.top == 0 && self.saved_main.is_none() {
                self.push_scrollback(r);
            }
            self.grid.insert(self.bottom, vec![self.blank(); self.cols]);
        }
    }

    fn scroll_down(&mut self, n: usize) {
        for _ in 0..n {
            self.grid.remove(self.bottom);
            self.grid.insert(self.top, vec![self.blank(); self.cols]);
        }
    }

    /// Erased cells keep the current background colour, as xterm does.
    fn blank(&self) -> Cell {
        Cell { ch: ' ', a: Attr { bg: self.attr.bg, ..PLAIN } }
    }

    fn line_feed(&mut self) {
        if self.y == self.bottom {
            self.scroll_up(1);
        } else if self.y + 1 < self.rows {
            self.y += 1;
        }
    }

    fn put(&mut self, ch: char) {
        if self.wrap_next {
            if self.autowrap {
                self.x = 0;
                self.line_feed();
            }
            self.wrap_next = false;
        }
        self.grid[self.y][self.x] = Cell { ch, a: self.attr };
        if self.x + 1 >= self.cols {
            self.wrap_next = true;
        } else {
            self.x += 1;
        }
    }

    pub fn feed(&mut self, bytes: &[u8]) {
        for &b in bytes {
            self.byte(b);
        }
    }

    fn byte(&mut self, b: u8) {
        // UTF-8: collect continuation bytes, then handle the character.
        if !self.utf8.is_empty() {
            if b & 0xc0 == 0x80 {
                self.utf8.push(b);
                let need = match self.utf8[0] {
                    0xc0..=0xdf => 2,
                    0xe0..=0xef => 3,
                    _ => 4,
                };
                if self.utf8.len() == need {
                    let s = String::from_utf8(std::mem::take(&mut self.utf8)).unwrap_or_else(|_| "\u{fffd}".into());
                    for c in s.chars() {
                        self.char(c);
                    }
                }
                return;
            }
            self.utf8.clear();
            self.char('\u{fffd}');
        }
        if b >= 0xc0 && b < 0xf8 && self.state != State::Osc {
            self.utf8.push(b);
            return;
        }
        if b >= 0x80 && self.state != State::Osc {
            self.char('\u{fffd}');
            return;
        }
        self.char(b as char);
    }

    fn char(&mut self, c: char) {
        match self.state {
            State::Ground => self.ground(c),
            State::Esc => self.esc(c),
            State::EscCharset => self.state = State::Ground,
            State::Csi => {
                if ('\u{40}'..='\u{7e}').contains(&c) {
                    let p = std::mem::take(&mut self.params);
                    self.state = State::Ground;
                    self.csi(c, &p);
                } else if c == '\x1b' {
                    self.params.clear();
                    self.state = State::Esc;
                } else if self.params.len() < 64 {
                    self.params.push(c);
                }
            }
            State::Osc => match c {
                '\x07' => self.end_osc(),
                '\x1b' => self.state = State::OscEsc,
                _ if self.osc.len() < 512 => self.osc.push(c),
                _ => {}
            },
            State::OscEsc => {
                if c == '\\' {
                    self.end_osc();
                } else {
                    self.state = State::Ground;
                    self.osc.clear();
                }
            }
        }
    }

    fn end_osc(&mut self) {
        let o = std::mem::take(&mut self.osc);
        if let Some(t) = o.strip_prefix("0;").or_else(|| o.strip_prefix("2;")) {
            self.title = t.chars().filter(|c| !c.is_control()).take(120).collect();
        }
        self.state = State::Ground;
    }

    fn ground(&mut self, c: char) {
        match c {
            '\x1b' => self.state = State::Esc,
            '\r' => {
                self.x = 0;
                self.wrap_next = false;
            }
            '\n' | '\x0b' | '\x0c' => {
                self.line_feed();
                self.wrap_next = false;
            }
            '\x08' => {
                if self.wrap_next {
                    self.wrap_next = false;
                } else {
                    self.x = self.x.saturating_sub(1);
                }
            }
            '\t' => {
                self.x = ((self.x / 8 + 1) * 8).min(self.cols - 1);
                self.wrap_next = false;
            }
            '\x07' | '\0' | '\x0e' | '\x0f' | '\x7f' => {}
            c if (c as u32) < 0x20 => {}
            c => self.put(c),
        }
    }

    fn esc(&mut self, c: char) {
        self.state = State::Ground;
        match c {
            '[' => {
                self.params.clear();
                self.state = State::Csi;
            }
            ']' => {
                self.osc.clear();
                self.state = State::Osc;
            }
            '(' | ')' | '*' | '+' | '#' | '%' => self.state = State::EscCharset,
            '7' => self.saved = (self.x, self.y, self.attr),
            '8' => {
                (self.x, self.y, self.attr) = self.saved;
                self.x = self.x.min(self.cols - 1);
                self.y = self.y.min(self.rows - 1);
                self.wrap_next = false;
            }
            'D' => self.line_feed(),
            'E' => {
                self.x = 0;
                self.line_feed();
            }
            'M' => {
                if self.y == self.top {
                    self.scroll_down(1);
                } else {
                    self.y = self.y.saturating_sub(1);
                }
            }
            'c' => {
                let (cols, rows) = (self.cols, self.rows);
                let scrolled = std::mem::take(&mut self.scrolled);
                *self = Term::new(cols, rows);
                self.scrolled = scrolled;
            }
            _ => {}
        }
    }

    fn csi(&mut self, f: char, p: &str) {
        let private = p.starts_with('?');
        let body = p.trim_start_matches(['?', '>', '=', '!']);
        let nums: Vec<i64> = body.split(';').map(|s| s.split(':').next().unwrap_or("").parse::<i64>().unwrap_or(-1)).collect();
        let n = |i: usize, d: i64| -> usize { nums.get(i).copied().filter(|v| *v > 0).unwrap_or(d) as usize };
        let (cols, rows) = (self.cols, self.rows);
        self.wrap_next = false;
        match f {
            'A' => self.y = self.y.saturating_sub(n(0, 1)).max(if self.y >= self.top { self.top } else { 0 }),
            'B' | 'e' => self.y = (self.y + n(0, 1)).min(if self.y <= self.bottom { self.bottom } else { rows - 1 }),
            'C' | 'a' => self.x = (self.x + n(0, 1)).min(cols - 1),
            'D' => self.x = self.x.saturating_sub(n(0, 1)),
            'E' => {
                self.y = (self.y + n(0, 1)).min(rows - 1);
                self.x = 0;
            }
            'F' => {
                self.y = self.y.saturating_sub(n(0, 1));
                self.x = 0;
            }
            'G' | '`' => self.x = (n(0, 1) - 1).min(cols - 1),
            'd' => self.y = (n(0, 1) - 1).min(rows - 1),
            'H' | 'f' => {
                self.y = (n(0, 1) - 1).min(rows - 1);
                self.x = (n(1, 1) - 1).min(cols - 1);
            }
            'J' => {
                let blank = self.blank();
                let (x, y) = (self.x, self.y);
                match nums.first().copied().unwrap_or(0).max(0) {
                    0 => {
                        for c in x..cols {
                            self.grid[y][c] = blank;
                        }
                        for r in y + 1..rows {
                            self.grid[r] = vec![blank; cols];
                        }
                    }
                    1 => {
                        for r in 0..y {
                            self.grid[r] = vec![blank; cols];
                        }
                        for c in 0..=x.min(cols - 1) {
                            self.grid[y][c] = blank;
                        }
                    }
                    _ => {
                        for r in 0..rows {
                            self.grid[r] = vec![blank; cols];
                        }
                    }
                }
            }
            'K' => {
                let blank = self.blank();
                let (x, y) = (self.x, self.y);
                let (a, b) = match nums.first().copied().unwrap_or(0).max(0) {
                    0 => (x, cols),
                    1 => (0, x + 1),
                    _ => (0, cols),
                };
                for c in a..b.min(cols) {
                    self.grid[y][c] = blank;
                }
            }
            'X' => {
                let blank = self.blank();
                for c in self.x..(self.x + n(0, 1)).min(cols) {
                    self.grid[self.y][c] = blank;
                }
            }
            '@' => {
                let blank = self.blank();
                let row = &mut self.grid[self.y];
                for _ in 0..n(0, 1).min(cols - self.x) {
                    row.insert(self.x, blank);
                    row.pop();
                }
            }
            'P' => {
                let blank = self.blank();
                let row = &mut self.grid[self.y];
                for _ in 0..n(0, 1).min(cols - self.x) {
                    row.remove(self.x);
                    row.push(blank);
                }
            }
            'L' => {
                if self.y >= self.top && self.y <= self.bottom {
                    for _ in 0..n(0, 1).min(self.bottom - self.y + 1) {
                        self.grid.remove(self.bottom);
                        self.grid.insert(self.y, vec![self.blank(); cols]);
                    }
                    self.x = 0;
                }
            }
            'M' => {
                if self.y >= self.top && self.y <= self.bottom {
                    for _ in 0..n(0, 1).min(self.bottom - self.y + 1) {
                        self.grid.remove(self.y);
                        self.grid.insert(self.bottom, vec![self.blank(); cols]);
                    }
                    self.x = 0;
                }
            }
            'S' if !private => self.scroll_up(n(0, 1).min(rows)),
            'T' if !private => self.scroll_down(n(0, 1).min(rows)),
            'r' if !private => {
                let t = n(0, 1) - 1;
                let b = n(1, rows as i64) - 1;
                if t < b && b < rows {
                    self.top = t;
                    self.bottom = b;
                    self.x = 0;
                    self.y = 0;
                }
            }
            's' if !private => self.saved = (self.x, self.y, self.attr),
            'u' if !private => {
                (self.x, self.y, self.attr) = self.saved;
                self.x = self.x.min(cols - 1);
                self.y = self.y.min(rows - 1);
            }
            'm' if !private => self.sgr(&nums),
            'h' | 'l' if private => {
                let on = f == 'h';
                for m in &nums {
                    match m {
                        1 => self.app_cursor = on,
                        7 => self.autowrap = on,
                        25 => self.cursor_visible = on,
                        47 | 1047 | 1049 => self.alt_screen(on, *m == 1049),
                        _ => {}
                    }
                }
            }
            _ => {}
        }
    }

    fn alt_screen(&mut self, on: bool, save_cursor: bool) {
        if on && self.saved_main.is_none() {
            let g = std::mem::replace(&mut self.grid, vec![vec![BLANK; self.cols]; self.rows]);
            self.saved_main = Some((g, self.x, self.y));
            if save_cursor {
                self.saved = (self.x, self.y, self.attr);
            }
        } else if !on {
            if let Some((g, x, y)) = self.saved_main.take() {
                self.grid = g;
                self.x = x.min(self.cols - 1);
                self.y = y.min(self.rows - 1);
            }
        }
        self.top = 0;
        self.bottom = self.rows - 1;
    }

    fn sgr(&mut self, nums: &[i64]) {
        let mut i = 0;
        if nums.is_empty() {
            self.attr = PLAIN;
        }
        while i < nums.len() {
            match nums[i] {
                -1 | 0 => self.attr = PLAIN,
                1 => self.attr.bold = true,
                4 => self.attr.underline = true,
                7 => self.attr.inverse = true,
                22 => self.attr.bold = false,
                24 => self.attr.underline = false,
                27 => self.attr.inverse = false,
                n @ 30..=37 => self.attr.fg = (n - 30) as i16,
                39 => self.attr.fg = -1,
                n @ 40..=47 => self.attr.bg = (n - 40) as i16,
                49 => self.attr.bg = -1,
                n @ 90..=97 => self.attr.fg = (n - 90 + 8) as i16,
                n @ 100..=107 => self.attr.bg = (n - 100 + 8) as i16,
                38 | 48 => {
                    let fg = nums[i] == 38;
                    let col = match nums.get(i + 1) {
                        Some(5) => {
                            i += 2;
                            nums.get(i).copied().filter(|c| (0..=255).contains(c)).map(|c| c as i16)
                        }
                        Some(2) => {
                            i += 4;
                            let (r, g, b) = (nums.get(i - 2).copied().unwrap_or(0), nums.get(i - 1).copied().unwrap_or(0), nums.get(i).copied().unwrap_or(0));
                            Some(rgb_to_16(r, g, b))
                        }
                        _ => None,
                    };
                    if let Some(c) = col {
                        if fg {
                            self.attr.fg = c;
                        } else {
                            self.attr.bg = c;
                        }
                    }
                }
                _ => {}
            }
            i += 1;
        }
    }

    fn row_value(r: &[Cell]) -> Value {
        // Segments of [text, classes]; trailing plain blanks dropped.
        let end = r.iter().rposition(|c| c.ch != ' ' || c.a.bg >= 0 || c.a.inverse).map(|p| p + 1).unwrap_or(0);
        let mut segs: Vec<Value> = Vec::new();
        let mut cur = String::new();
        let mut cur_a: Option<Attr> = None;
        for c in &r[..end] {
            if cur_a != Some(c.a) {
                if let Some(a) = cur_a {
                    segs.push(Value::Arr(vec![std::mem::take(&mut cur).into(), classes(a).into()]));
                }
                cur_a = Some(c.a);
            }
            cur.push(c.ch);
        }
        if let Some(a) = cur_a {
            segs.push(Value::Arr(vec![cur.into(), classes(a).into()]));
        }
        Value::Arr(segs)
    }

    /// The screen, the rows that scrolled off since the last view, and the cursor.
    pub fn view(&mut self) -> Value {
        let scrolled: Vec<Value> = std::mem::take(&mut self.scrolled).iter().map(|r| Term::row_value(r)).collect();
        obj(vec![
            ("cols", self.cols.into()),
            ("rows", self.rows.into()),
            ("screen", Value::Arr(self.grid.iter().map(|r| Term::row_value(r)).collect())),
            ("scrolled", Value::Arr(scrolled)),
            ("cursor", obj(vec![("x", self.x.into()), ("y", self.y.into()), ("visible", self.cursor_visible.into())])),
            ("alt", self.saved_main.is_some().into()),
            ("title", self.title.clone().into()),
        ])
    }

    /// Plain text of the screen (for tests and copying).
    pub fn text(&self) -> String {
        self.grid.iter().map(|r| r.iter().map(|c| c.ch).collect::<String>().trim_end().to_string()).collect::<Vec<_>>().join("\n").trim_end().to_string()
    }
}

fn rgb_to_16(r: i64, g: i64, b: i64) -> i16 {
    let bright = r.max(g).max(b) > 170;
    let bit = |v: i64| if v > 85 { 1 } else { 0 };
    let idx = bit(r) | bit(g) << 1 | bit(b) << 2;
    (idx + if bright && idx != 0 { 8 } else { 0 }) as i16
}

/// CSS classes for an attribute: f0..f15 or fx (256 colours folded to 16), b0..b15, bold, inv, ul.
fn classes(a: Attr) -> String {
    let fold = |c: i16| -> i16 {
        if c < 16 {
            return c;
        }
        if c >= 232 {
            return if c >= 244 { 7 } else { 8 };
        }
        let v = c - 16;
        let (r, g, b) = (v / 36, (v / 6) % 6, v % 6);
        rgb_to_16(r as i64 * 51, g as i64 * 51, b as i64 * 51)
    };
    let mut s = Vec::new();
    let (mut fg, mut bg) = (a.fg, a.bg);
    if a.inverse {
        std::mem::swap(&mut fg, &mut bg);
        if fg < 0 {
            s.push("fi".to_string());
        }
        if bg < 0 {
            s.push("bi".to_string());
        }
    }
    if fg >= 0 {
        s.push(format!("f{}", fold(fg)));
    }
    if bg >= 0 {
        s.push(format!("b{}", fold(bg)));
    }
    if a.bold {
        s.push("bold".into());
    }
    if a.underline {
        s.push("ul".into());
    }
    s.join(" ")
}

/// The bytes a key sends to the shell.
pub fn key_bytes(key: &str, ctrl: bool, alt: bool, app_cursor: bool, text: &str) -> Vec<u8> {
    let arrow = |c: char| if app_cursor { format!("\x1bO{c}") } else { format!("\x1b[{c}") };
    let mut out: Vec<u8> = match key {
        "Enter" => b"\r".to_vec(),
        "Backspace" => vec![0x7f],
        "Tab" => b"\t".to_vec(),
        "Esc" | "Escape" => vec![0x1b],
        "Up" | "ArrowUp" => arrow('A').into_bytes(),
        "Down" | "ArrowDown" => arrow('B').into_bytes(),
        "Right" | "ArrowRight" => arrow('C').into_bytes(),
        "Left" | "ArrowLeft" => arrow('D').into_bytes(),
        "Home" => arrow('H').into_bytes(),
        "End" => arrow('F').into_bytes(),
        "PageUp" => b"\x1b[5~".to_vec(),
        "PageDown" => b"\x1b[6~".to_vec(),
        "Delete" => b"\x1b[3~".to_vec(),
        "Insert" => b"\x1b[2~".to_vec(),
        "F1" => b"\x1bOP".to_vec(),
        "F2" => b"\x1bOQ".to_vec(),
        "F3" => b"\x1bOR".to_vec(),
        "F4" => b"\x1bOS".to_vec(),
        "F10" => b"\x1b[21~".to_vec(),
        _ => {
            if ctrl {
                if let Some(c) = text.chars().next() {
                    let c = c.to_ascii_lowercase();
                    match c {
                        'a'..='z' => vec![(c as u8) & 0x1f],
                        '@' | ' ' | '2' => vec![0],
                        '[' | '3' => vec![0x1b],
                        '\\' | '4' => vec![0x1c],
                        ']' | '5' => vec![0x1d],
                        '^' | '6' => vec![0x1e],
                        '_' | '7' | '/' => vec![0x1f],
                        '?' | '8' => vec![0x7f],
                        _ => text.as_bytes().to_vec(),
                    }
                } else {
                    Vec::new()
                }
            } else {
                text.replace("\r\n", "\r").replace('\n', "\r").into_bytes()
            }
        }
    };
    if alt && !out.is_empty() {
        out.insert(0, 0x1b);
    }
    out
}

thread_local! {
    static TERMS: RefCell<(u32, HashMap<u32, Term>)> = RefCell::new((0, HashMap::new()));
}
pub const MAX_TERMS: usize = 16;

pub fn call(op: &str, v: &Value) -> Option<Value> {
    let id = v.get("id").as_u32().unwrap_or(0);
    let size = |d: usize, k: &str| v.get(k).as_u32().map(|x| x as usize).unwrap_or(d);
    TERMS.with(|t| {
        let mut t = t.borrow_mut();
        Some(
        match op {
            "term.open" => {
                if t.1.len() >= MAX_TERMS {
                    if let Some(oldest) = t.1.keys().min().copied() {
                        t.1.remove(&oldest);
                    }
                }
                t.0 += 1;
                let n = t.0;
                t.1.insert(n, Term::new(size(80, "cols"), size(24, "rows")));
                obj(vec![("id", n.into())])
            }
            "term.close" => {
                t.1.remove(&id);
                obj(vec![("ok", true.into())])
            }
            "term.feed" | "term.resize" | "term.view" | "term.key" | "term.text" => {
                let Some(term) = t.1.get_mut(&id) else { return Some(obj(vec![("ok", false.into()), ("error", "no_terminal".into())])) };
                match op {
                    "term.feed" => {
                        if let Some(bytes) = b64_decode(v.get("data").str_or("")) {
                            term.feed(&bytes);
                        }
                        term.view()
                    }
                    "term.resize" => {
                        term.resize(size(term.cols, "cols"), size(term.rows, "rows"));
                        term.view()
                    }
                    "term.key" => obj(vec![("data", b64_encode(&key_bytes(v.get("key").str_or(""), v.get("ctrl").truthy(), v.get("alt").truthy(), term.app_cursor, v.get("text").str_or(""))).into())]),
                    "term.text" => obj(vec![("text", term.text().into())]),
                    _ => term.view(),
                }
            }
            _ => return None,
        })
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn t(cols: usize, rows: usize, s: &str) -> Term {
        let mut t = Term::new(cols, rows);
        t.feed(s.as_bytes());
        t
    }

    #[test]
    fn text_wraps_and_scrolls() {
        let mut x = t(10, 4, "abcdefghijKL\r\nline2\r\nline3\r\nline4");
        assert_eq!(x.text(), "KL\nline2\nline3\nline4");
        let v = x.view();
        assert_eq!(v.get("scrolled").as_arr().len(), 1, "abcdefghij scrolled off");
    }

    #[test]
    fn cursor_moves_and_erase() {
        let x = t(20, 5, "hello world\x1b[1;7HWORLD\x1b[2;1Hsecond\x1b[1;3H\x1b[K");
        assert_eq!(x.text(), "he\nsecond");
        let y = t(20, 3, "abc\x1b[2J\x1b[Hx");
        assert_eq!(y.text(), "x");
        let z = t(20, 3, "abcdef\x1b[1;3H\x1b[2P");
        assert_eq!(z.text(), "abef");
        let w = t(20, 3, "abcdef\x1b[1;3H\x1b[2@");
        assert_eq!(w.text(), "ab  cdef");
    }

    #[test]
    fn colours_and_classes() {
        let mut x = t(40, 2, "\x1b[01;32madmin@nas\x1b[00m:\x1b[01;34m~\x1b[00m$ ");
        let v = x.view();
        let row = &v.get("screen").as_arr()[0].as_arr().to_vec();
        assert_eq!(row[0].as_arr()[0].as_str(), Some("admin@nas"));
        assert_eq!(row[0].as_arr()[1].as_str(), Some("f2 bold"));
        assert_eq!(row[2].as_arr()[1].as_str(), Some("f4 bold"));
        let inv = t(10, 2, "\x1b[7mX\x1b[27mY").view();
        assert_eq!(inv.get("screen").as_arr()[0].as_arr()[0].as_arr()[1].as_str(), Some("fi bi"));
        let c256 = t(10, 2, "\x1b[38;5;196mR").view();
        assert_eq!(c256.get("screen").as_arr()[0].as_arr()[0].as_arr()[1].as_str(), Some("f9"));
    }

    #[test]
    fn alternate_screen_and_scroll_region() {
        let mut x = t(20, 4, "prompt$ top\r\n\x1b[?1049h\x1b[2J\x1b[Hfull screen app\x1b[?1049l");
        assert_eq!(x.text(), "prompt$ top");
        let mut y = t(10, 5, "1\r\n2\r\n3\r\n4\r\n5\x1b[2;4r\x1b[4;1H\nX");
        assert_eq!(y.text(), "1\n3\n4\nX\n5");
        assert!(y.view().get("scrolled").as_arr().is_empty(), "a scroll region does not add to the scrollback");
        x.resize(30, 6);
        assert_eq!(x.view().get("cols").as_u32(), Some(30));
    }

    #[test]
    fn utf8_and_titles() {
        let mut x = t(20, 2, "\x1b]0;admin@nas: ~\x07caf\u{e9} \u{2713}");
        assert_eq!(x.text(), "caf\u{e9} \u{2713}");
        assert_eq!(x.view().get("title").as_str(), Some("admin@nas: ~"));
        let mut split = Term::new(20, 2);
        let b = "\u{2713}".as_bytes();
        split.feed(&b[..1]);
        split.feed(&b[1..]);
        assert_eq!(split.text(), "\u{2713}");
    }

    #[test]
    fn keys() {
        assert_eq!(key_bytes("Up", false, false, false, ""), b"\x1b[A");
        assert_eq!(key_bytes("Up", false, false, true, ""), b"\x1bOA");
        assert_eq!(key_bytes("", true, false, false, "c"), vec![3]);
        assert_eq!(key_bytes("", false, false, false, "ls -la\n"), b"ls -la\r");
        assert_eq!(key_bytes("Esc", false, false, false, ""), vec![0x1b]);
        assert_eq!(key_bytes("", false, true, false, "b"), b"\x1bb");
    }

    #[test]
    fn ops() {
        let id = call("term.open", &obj(vec![("cols", 40u32.into()), ("rows", 10u32.into())])).unwrap().get("id").as_u32().unwrap();
        let v = call("term.feed", &obj(vec![("id", id.into()), ("data", b64_encode(b"\x1b[?1hhi").into())])).unwrap();
        assert_eq!(v.get("screen").as_arr()[0].as_arr()[0].as_arr()[0].as_str(), Some("hi"));
        let k = call("term.key", &obj(vec![("id", id.into()), ("key", "Left".into())])).unwrap();
        assert_eq!(b64_decode(k.get("data").str_or("")).unwrap(), b"\x1bOD");
        assert!(call("term.close", &obj(vec![("id", id.into())])).unwrap().get("ok").truthy());
        assert_eq!(call("term.view", &obj(vec![("id", id.into())])).unwrap().get("error").as_str(), Some("no_terminal"));
    }
}
