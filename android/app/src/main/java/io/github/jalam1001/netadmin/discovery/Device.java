package io.github.jalam1001.netadmin.discovery;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;

/** One discovered host. Every field that was not observed stays null. */
public final class Device {
    public static final String REACHABLE = "reachable";
    public static final String MDNS_ONLY = "mdns_only";
    public static final String NOT_RESPONDING = "not_responding";

    public final int ip;
    public String reachability;
    public String method;
    public Integer rttMs;
    public String hostname;
    public String hostnameSource;
    public final List<Map<String, Object>> names = new ArrayList<>();
    public String mac;
    public String macSource;
    public String manufacturer;
    public String manufacturerNote;
    public final Set<String> services = new LinkedHashSet<>();
    public boolean isGateway;
    public boolean isSelf;
    public long lastSeen;

    Device(int ip) {
        this.ip = ip;
    }

    synchronized void addName(String name, String source) {
        if (name == null) return;
        String n = name.endsWith(".") ? name.substring(0, name.length() - 1) : name;
        if (n.isEmpty() || n.equals(Ipv4.format(ip))) return; // an echo of the address is not a name
        for (Map<String, Object> e : names) if (n.equalsIgnoreCase((String) e.get("name"))) return;
        Map<String, Object> e = new LinkedHashMap<>();
        e.put("name", n);
        e.put("source", source);
        names.add(e);
        if (hostname == null) {
            hostname = n;
            hostnameSource = source;
        }
    }

    synchronized void setMac(String value, String source) {
        if (value == null || mac != null) return;
        mac = value;
        macSource = source;
        int first = Integer.parseInt(value.substring(0, 2), 16);
        if ((first & 0x02) != 0) {
            manufacturerNote = "Locally administered (often randomized) address; no manufacturer is registered for it";
        } else {
            manufacturerNote = "No openly licensed vendor (OUI) database is bundled in this version";
        }
    }

    synchronized Map<String, Object> toMap() {
        Map<String, Object> m = new LinkedHashMap<>();
        m.put("ip", Ipv4.format(ip));
        m.put("reachability", reachability);
        m.put("method", method);
        m.put("rttMs", rttMs);
        m.put("hostname", hostname);
        m.put("hostnameSource", hostnameSource);
        m.put("names", new ArrayList<>(names));
        m.put("mac", mac);
        m.put("macSource", macSource);
        m.put("manufacturer", manufacturer);
        m.put("manufacturerNote", manufacturerNote);
        m.put("services", new ArrayList<>(services));
        m.put("isGateway", isGateway);
        m.put("isSelf", isSelf);
        m.put("lastSeen", lastSeen);
        return m;
    }
}
