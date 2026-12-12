package io.github.jalam1001.netadmin.discovery;

import java.io.ByteArrayOutputStream;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;

/**
 * Just enough of the DNS wire format (RFC 1035) for mDNS (RFC 6762)
 * discovery: building PTR queries and reading the records in a response.
 */
public final class DnsWire {
    private DnsWire() {}

    public static final int TYPE_A = 1;
    public static final int TYPE_PTR = 12;
    public static final int TYPE_TXT = 16;
    public static final int TYPE_SRV = 33;

    public static final class Record {
        public final String name;
        public final int type;
        /** PTR/SRV target name, dotted IPv4 for A, null otherwise. */
        public final String data;

        Record(String name, int type, String data) {
            this.name = name;
            this.type = type;
            this.data = data;
        }

        @Override
        public String toString() {
            return name + " " + type + " " + data;
        }
    }

    /** in-addr.arpa name for an address: 4.3.2.1.in-addr.arpa for 1.2.3.4. */
    public static String reverseName(int a) {
        return (a & 255) + "." + ((a >>> 8) & 255) + "." + ((a >>> 16) & 255) + "." + ((a >>> 24) & 255)
                + ".in-addr.arpa";
    }

    /** A query with one PTR question. unicastResponse sets the mDNS QU bit. */
    public static byte[] ptrQuery(int id, String name, boolean unicastResponse) {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        u16(out, id);
        u16(out, 0); // standard query
        u16(out, 1); // QDCOUNT
        u16(out, 0);
        u16(out, 0);
        u16(out, 0);
        for (String label : name.split("\\.")) {
            byte[] b = label.getBytes(StandardCharsets.UTF_8);
            if (b.length == 0 || b.length > 63) throw new IllegalArgumentException("bad label in " + name);
            out.write(b.length);
            out.write(b, 0, b.length);
        }
        out.write(0);
        u16(out, TYPE_PTR);
        u16(out, unicastResponse ? 0x8001 : 0x0001);
        return out.toByteArray();
    }

    private static void u16(ByteArrayOutputStream out, int v) {
        out.write((v >>> 8) & 255);
        out.write(v & 255);
    }

    /** Transaction id of a message, or -1 if too short. */
    public static int id(byte[] m, int len) {
        return len < 2 ? -1 : ((m[0] & 255) << 8) | (m[1] & 255);
    }

    /** Every answer, authority and additional record. Returns what it could read on malformed input. */
    public static List<Record> parse(byte[] m, int len) {
        List<Record> out = new ArrayList<>();
        try {
            if (len < 12) return out;
            int qd = u16(m, 4), an = u16(m, 6), ns = u16(m, 8), ar = u16(m, 10);
            int[] pos = {12};
            for (int i = 0; i < qd; i++) {
                name(m, len, pos);
                pos[0] += 4;
            }
            int total = an + ns + ar;
            for (int i = 0; i < total && pos[0] < len; i++) {
                String n = name(m, len, pos);
                int p = pos[0];
                if (p + 10 > len) break;
                int type = u16(m, p);
                int rdlen = u16(m, p + 8);
                int rd = p + 10;
                if (rd + rdlen > len) break;
                String data = null;
                if (type == TYPE_A && rdlen == 4) {
                    data = (m[rd] & 255) + "." + (m[rd + 1] & 255) + "." + (m[rd + 2] & 255) + "." + (m[rd + 3] & 255);
                } else if (type == TYPE_PTR) {
                    data = name(m, len, new int[]{rd});
                } else if (type == TYPE_SRV && rdlen > 6) {
                    data = name(m, len, new int[]{rd + 6});
                }
                out.add(new Record(n, type, data));
                pos[0] = rd + rdlen;
            }
        } catch (RuntimeException e) {
            // Malformed packet: keep what was read.
        }
        return out;
    }

    private static int u16(byte[] m, int p) {
        return ((m[p] & 255) << 8) | (m[p + 1] & 255);
    }

    /** Read a possibly compressed name at pos[0], advancing pos past it. */
    static String name(byte[] m, int len, int[] pos) {
        StringBuilder sb = new StringBuilder();
        int p = pos[0];
        int jumps = 0;
        boolean jumped = false;
        while (true) {
            if (p >= len) throw new IndexOutOfBoundsException();
            int l = m[p] & 255;
            if (l == 0) {
                p++;
                break;
            }
            if ((l & 0xc0) == 0xc0) {
                if (p + 1 >= len || ++jumps > 16) throw new IndexOutOfBoundsException();
                int target = ((l & 0x3f) << 8) | (m[p + 1] & 255);
                if (!jumped) pos[0] = p + 2;
                jumped = true;
                p = target;
                continue;
            }
            if (l > 63 || p + 1 + l > len) throw new IndexOutOfBoundsException();
            if (sb.length() > 0) sb.append('.');
            sb.append(new String(m, p + 1, l, StandardCharsets.UTF_8));
            p += 1 + l;
        }
        if (!jumped) pos[0] = p;
        return sb.toString();
    }
}
