package io.github.jalam1001.netadmin.discovery;

/**
 * Scan-range parsing and validation. The rules match the Rust core
 * (core/src/lib.rs, parse_range) and are checked against the shared vectors
 * in tests/range-vectors.txt, so the dashboard and the native engine accept
 * exactly the same ranges.
 */
public final class IpRange {
    public static final int MAX_ADDRESSES = 1024;

    /** Base address and prefix of each block a scan may target. */
    private static final long[][] BLOCKS = {
            {0x0a000000L, 8},  // 10.0.0.0/8
            {0xac100000L, 12}, // 172.16.0.0/12
            {0xc0a80000L, 16}, // 192.168.0.0/16
            {0xa9fe0000L, 16}, // 169.254.0.0/16 link-local
            {0x7f000000L, 8},  // 127.0.0.0/8 loopback
    };

    public final long first;
    public final long last;

    private IpRange(long first, long last) {
        this.first = first;
        this.last = last;
    }

    public int count() {
        return (int) (last - first + 1);
    }

    public boolean contains(int addr) {
        long a = addr & 0xffffffffL;
        return a >= first && a <= last;
    }

    @Override
    public String toString() {
        return first == last ? Ipv4.format((int) first)
                : Ipv4.format((int) first) + "-" + Ipv4.format((int) last);
    }

    public static final class Invalid extends Exception {
        private static final long serialVersionUID = 1L;
        public final String code;

        Invalid(String code) {
            super(code);
            this.code = code;
        }
    }

    /** Index of the allowed block containing a, or -1. */
    public static int block(long a) {
        for (int i = 0; i < BLOCKS.length; i++) {
            long m = Ipv4.mask((int) BLOCKS[i][1]) & 0xffffffffL;
            if ((a & m) == BLOCKS[i][0]) return i;
        }
        return -1;
    }

    public static boolean isLocal(int addr) {
        return block(addr & 0xffffffffL) >= 0;
    }

    public static IpRange parse(String text) throws Invalid {
        String t = text == null ? "" : text.trim();
        long first, last;
        int slash = t.indexOf('/');
        int dash = t.indexOf('-');
        if (slash >= 0) {
            Long a = Ipv4.parse(t.substring(0, slash).trim());
            String p = t.substring(slash + 1).trim();
            if (a == null || p.isEmpty() || p.length() > 2 || !p.chars().allMatch(Character::isDigit)) {
                throw new Invalid("syntax");
            }
            int prefix = Integer.parseInt(p);
            if (prefix > 32) throw new Invalid("syntax");
            long m = Ipv4.mask(prefix) & 0xffffffffL;
            long net = a & m;
            long bcast = net | (~m & 0xffffffffL);
            if (prefix <= 30) {
                first = net + 1;
                last = bcast - 1;
            } else {
                first = net;
                last = bcast;
            }
        } else if (dash >= 0) {
            Long a = Ipv4.parse(t.substring(0, dash).trim());
            String b = t.substring(dash + 1).trim();
            if (a == null) throw new Invalid("syntax");
            Long e;
            if (b.contains(".")) {
                e = Ipv4.parse(b);
            } else {
                Integer o = Ipv4.octet(b);
                e = o == null ? null : (a & 0xffffff00L) | o;
            }
            if (e == null) throw new Invalid("syntax");
            if (e < a) throw new Invalid("reversed");
            first = a;
            last = e;
        } else {
            Long a = Ipv4.parse(t);
            if (a == null) throw new Invalid("syntax");
            first = last = a;
        }
        int b1 = block(first), b2 = block(last);
        if (b1 < 0 || b2 < 0) throw new Invalid("public");
        if (b1 != b2) throw new Invalid("spans_blocks");
        if (last - first >= MAX_ADDRESSES) throw new Invalid("too_large");
        return new IpRange(first, last);
    }

    /**
     * Default range for a device address and prefix: the whole subnet when it
     * has at most MAX_ADDRESSES addresses, otherwise the /24 that contains the
     * device. Returns null when the address is not in an allowed block.
     */
    public static String suggest(int addr, int prefix) {
        if (!isLocal(addr)) return null;
        int p = prefix < 22 ? 24 : Math.min(prefix, 32);
        int net = addr & Ipv4.mask(p);
        return Ipv4.format(net) + "/" + p;
    }
}
