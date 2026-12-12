package io.github.jalam1001.netadmin.discovery;

import java.nio.charset.StandardCharsets;

/**
 * NetBIOS node status query (RFC 1002, NBSTAT). Windows and Samba hosts
 * answer it on UDP port 137 with their NetBIOS names and, usually, the MAC
 * address of the answering interface. This needs no root and no neighbor
 * table, so it is one of the few ways an Android app can learn a MAC.
 */
public final class NetBios {
    private NetBios() {}

    public static final class Status {
        public final String name;
        /** Lower-case colon form, or null when the host reported all zeros. */
        public final String mac;

        Status(String name, String mac) {
            this.name = name;
            this.mac = mac;
        }
    }

    public static byte[] nodeStatusRequest(int id) {
        byte[] q = new byte[12 + 34 + 4];
        q[0] = (byte) (id >>> 8);
        q[1] = (byte) id;
        q[5] = 1; // QDCOUNT
        q[12] = 0x20;
        // First-level encoding of "*" padded with NULs to 16 bytes.
        byte[] raw = new byte[16];
        raw[0] = '*';
        for (int i = 0; i < 16; i++) {
            q[13 + 2 * i] = (byte) ('A' + ((raw[i] >> 4) & 15));
            q[14 + 2 * i] = (byte) ('A' + (raw[i] & 15));
        }
        q[45] = 0;
        q[46] = 0;
        q[47] = 0x21; // NBSTAT
        q[48] = 0;
        q[49] = 1; // IN
        return q;
    }

    /** Parse a node status response, or return null if it is not one. */
    public static Status parse(byte[] m, int len) {
        try {
            if (len < 12 + 2 || (m[2] & 0x80) == 0) return null; // must be a response
            int an = ((m[6] & 255) << 8) | (m[7] & 255);
            if (an < 1) return null;
            int p = 12;
            int[] pos = {p};
            DnsWire.name(m, len, pos);
            p = pos[0];
            int type = ((m[p] & 255) << 8) | (m[p + 1] & 255);
            if (type != 0x21) return null;
            p += 10; // type, class, ttl, rdlength
            int count = m[p++] & 255;
            String unique = null, workstation = null;
            for (int i = 0; i < count; i++) {
                if (p + 18 > len) return null;
                String n = new String(m, p, 15, StandardCharsets.US_ASCII).trim();
                int suffix = m[p + 15] & 255;
                boolean group = (m[p + 16] & 0x80) != 0;
                if (!group && !n.isEmpty()) {
                    if (unique == null) unique = n;
                    if (suffix == 0 && workstation == null) workstation = n;
                }
                p += 18;
            }
            String mac = null;
            if (p + 6 <= len) {
                StringBuilder sb = new StringBuilder();
                boolean zero = true;
                for (int i = 0; i < 6; i++) {
                    int b = m[p + i] & 255;
                    if (b != 0) zero = false;
                    if (i > 0) sb.append(':');
                    sb.append(String.format("%02x", b));
                }
                if (!zero) mac = sb.toString();
            }
            String name = workstation != null ? workstation : unique;
            return name == null && mac == null ? null : new Status(name, mac);
        } catch (RuntimeException e) {
            return null;
        }
    }
}
