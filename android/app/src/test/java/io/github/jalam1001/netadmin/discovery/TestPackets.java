package io.github.jalam1001.netadmin.discovery;

import java.io.ByteArrayOutputStream;
import java.nio.charset.StandardCharsets;
import java.util.HashMap;
import java.util.Map;

/** Builds DNS and NetBIOS responses for tests, with name compression. */
final class TestPackets {
    private TestPackets() {}

    static byte[] response(int id, Object[][] records) {
        ByteArrayOutputStream o = new ByteArrayOutputStream();
        u16(o, id);
        u16(o, 0x8400);
        u16(o, 0);
        u16(o, records.length);
        u16(o, 0);
        u16(o, 0);
        Map<String, Integer> seen = new HashMap<>();
        for (Object[] r : records) {
            name(o, (String) r[0], seen);
            int type = (Integer) r[1];
            u16(o, type);
            u16(o, 0x8001);
            u16(o, 0);
            u16(o, 120);
            ByteArrayOutputStream rd = new ByteArrayOutputStream();
            if (type == DnsWire.TYPE_A) {
                for (String p : ((String) r[2]).split("\\.")) rd.write(Integer.parseInt(p));
                u16(o, 4);
                o.write(rd.toByteArray(), 0, 4);
            } else {
                // Compress the target against names already written.
                int start = o.size() + 2;
                ByteArrayOutputStream tmp = new ByteArrayOutputStream();
                Map<String, Integer> shifted = new HashMap<>(seen);
                nameAt(tmp, (String) r[2], shifted, start);
                byte[] b = tmp.toByteArray();
                u16(o, b.length);
                o.write(b, 0, b.length);
                seen.putAll(shifted);
            }
        }
        return o.toByteArray();
    }

    private static void name(ByteArrayOutputStream o, String n, Map<String, Integer> seen) {
        ByteArrayOutputStream tmp = new ByteArrayOutputStream();
        nameAt(tmp, n, seen, o.size());
        byte[] b = tmp.toByteArray();
        o.write(b, 0, b.length);
    }

    private static void nameAt(ByteArrayOutputStream o, String n, Map<String, Integer> seen, int base) {
        String rest = n;
        while (!rest.isEmpty()) {
            Integer ptr = seen.get(rest);
            if (ptr != null) {
                o.write(0xc0 | (ptr >> 8));
                o.write(ptr & 255);
                return;
            }
            seen.put(rest, base + o.size());
            int dot = rest.indexOf('.');
            String label = dot < 0 ? rest : rest.substring(0, dot);
            byte[] b = label.getBytes(StandardCharsets.UTF_8);
            o.write(b.length);
            o.write(b, 0, b.length);
            rest = dot < 0 ? "" : rest.substring(dot + 1);
        }
        o.write(0);
    }

    static byte[] netbiosResponse(int id, String[] names, int[] suffixes, boolean[] group, byte[] mac) {
        ByteArrayOutputStream o = new ByteArrayOutputStream();
        u16(o, id);
        u16(o, 0x8400);
        u16(o, 0);
        u16(o, 1);
        u16(o, 0);
        u16(o, 0);
        byte[] q = NetBios.nodeStatusRequest(id);
        o.write(q, 12, 34); // the encoded "*" name
        u16(o, 0x21);
        u16(o, 1);
        u16(o, 0);
        u16(o, 0);
        int rdlen = 1 + 18 * names.length + 6 + 40;
        u16(o, rdlen);
        o.write(names.length);
        for (int i = 0; i < names.length; i++) {
            byte[] n = new byte[15];
            java.util.Arrays.fill(n, (byte) ' ');
            byte[] s = names[i].getBytes(StandardCharsets.US_ASCII);
            System.arraycopy(s, 0, n, 0, s.length);
            o.write(n, 0, 15);
            o.write(suffixes[i]);
            o.write(group[i] ? 0x84 : 0x04);
            o.write(0);
        }
        o.write(mac, 0, 6);
        o.write(new byte[40], 0, 40); // statistics
        return o.toByteArray();
    }

    private static void u16(ByteArrayOutputStream o, int v) {
        o.write((v >>> 8) & 255);
        o.write(v & 255);
    }
}
