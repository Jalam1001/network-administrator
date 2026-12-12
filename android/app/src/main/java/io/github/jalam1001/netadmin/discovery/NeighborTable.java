package io.github.jalam1001.netadmin.discovery;

import java.io.BufferedReader;
import java.io.FileReader;
import java.io.InputStreamReader;
import java.util.HashMap;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.TimeUnit;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Reads the kernel's IPv4 neighbor (ARP) table where the platform allows it.
 *
 * On Linux this works for any user. On Android, apps targeting API 29 or
 * later cannot read /proc/net/arp, and apps targeting API 30 or later cannot
 * dump the table over netlink (ip neigh) either; SELinux denies both. This
 * class tries both and reports what happened instead of guessing.
 */
public final class NeighborTable {
    public final Map<String, String> macs = new HashMap<>();
    /** Human-readable account of each method tried. */
    public final StringBuilder status = new StringBuilder();

    private static final Pattern MAC = Pattern.compile("([0-9a-fA-F]{2}(?::[0-9a-fA-F]{2}){5})");

    public static NeighborTable read() {
        NeighborTable t = new NeighborTable();
        t.readProc();
        if (t.macs.isEmpty()) t.readIpNeigh();
        return t;
    }

    private void note(String s) {
        if (status.length() > 0) status.append("; ");
        status.append(s);
    }

    private void readProc() {
        int before = macs.size();
        try (BufferedReader r = new BufferedReader(new FileReader("/proc/net/arp"))) {
            r.readLine(); // header
            String line;
            while ((line = r.readLine()) != null) {
                String[] f = line.trim().split("\\s+");
                // IP address, HW type, Flags, HW address, Mask, Device
                if (f.length >= 4 && !"0x0".equals(f[2])) add(f[0], f[3]);
            }
            note("/proc/net/arp read, " + (macs.size() - before) + " entries");
        } catch (Exception e) {
            note("/proc/net/arp not readable (" + shortError(e) + ")");
        }
    }

    private void readIpNeigh() {
        int before = macs.size();
        Process p = null;
        try {
            p = new ProcessBuilder("ip", "-4", "neigh", "show").redirectErrorStream(true).start();
            StringBuilder all = new StringBuilder();
            try (BufferedReader r = new BufferedReader(new InputStreamReader(p.getInputStream()))) {
                String line;
                while ((line = r.readLine()) != null) {
                    all.append(line).append('\n');
                    String[] f = line.trim().split("\\s+");
                    int i = indexOf(f, "lladdr");
                    if (f.length > 0 && i > 0 && i + 1 < f.length) add(f[0], f[i + 1]);
                }
            }
            boolean done = p.waitFor(3, TimeUnit.SECONDS);
            int code = done ? p.exitValue() : -1;
            if (code != 0 && macs.size() == before) {
                String msg = all.toString().trim();
                if (msg.length() > 80) msg = msg.substring(0, 80);
                note("ip neigh failed (exit " + code + (msg.isEmpty() ? "" : ": " + msg) + ")");
            } else {
                note("ip neigh read, " + (macs.size() - before) + " entries");
            }
        } catch (Exception e) {
            note("ip neigh not available (" + shortError(e) + ")");
        } finally {
            if (p != null) p.destroy();
        }
    }

    private static int indexOf(String[] f, String s) {
        for (int i = 0; i < f.length; i++) if (s.equals(f[i])) return i;
        return -1;
    }

    private void add(String ip, String mac) {
        Matcher m = MAC.matcher(mac);
        if (Ipv4.parse(ip) == null || !m.matches()) return;
        String v = mac.toLowerCase(Locale.ROOT);
        if (!"00:00:00:00:00:00".equals(v)) macs.put(ip, v);
    }

    static String shortError(Exception e) {
        String m = e.getMessage();
        if (m == null) return e.getClass().getSimpleName();
        return m.length() > 80 ? m.substring(0, 80) : m;
    }
}
