package io.github.jalam1001.netadmin.discovery;

import java.net.Inet4Address;
import java.net.InetAddress;
import java.net.UnknownHostException;

/** IPv4 helpers. Addresses are held as big-endian ints. */
public final class Ipv4 {
    private Ipv4() {}

    public static String format(int a) {
        return ((a >>> 24) & 255) + "." + ((a >>> 16) & 255) + "." + ((a >>> 8) & 255) + "." + (a & 255);
    }

    /** Strict dotted quad: four decimal octets, no leading zeros. Returns null if invalid. */
    public static Long parse(String s) {
        if (s == null) return null;
        String[] parts = s.split("\\.", -1);
        if (parts.length != 4) return null;
        long v = 0;
        for (String p : parts) {
            Integer o = octet(p);
            if (o == null) return null;
            v = (v << 8) | o;
        }
        return v;
    }

    static Integer octet(String p) {
        if (p.isEmpty() || p.length() > 3) return null;
        for (int i = 0; i < p.length(); i++) {
            char c = p.charAt(i);
            if (c < '0' || c > '9') return null;
        }
        if (p.length() > 1 && p.charAt(0) == '0') return null;
        int v = Integer.parseInt(p);
        return v <= 255 ? v : null;
    }

    public static int fromInet(InetAddress a) {
        byte[] b = a.getAddress();
        return ((b[0] & 255) << 24) | ((b[1] & 255) << 16) | ((b[2] & 255) << 8) | (b[3] & 255);
    }

    public static Inet4Address toInet(int a) {
        byte[] b = {(byte) (a >>> 24), (byte) (a >>> 16), (byte) (a >>> 8), (byte) a};
        try {
            return (Inet4Address) InetAddress.getByAddress(b);
        } catch (UnknownHostException e) {
            throw new IllegalStateException(e); // cannot happen for 4 bytes
        }
    }

    public static int mask(int prefix) {
        return prefix == 0 ? 0 : (int) (0xffffffffL << (32 - prefix));
    }
}
