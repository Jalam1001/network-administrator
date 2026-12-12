package io.github.jalam1001.netadmin.discovery;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/** What the platform reports about the active network. Null fields are unknown. */
public final class NetworkInfo {
    public boolean available;
    public String interfaceName;
    public Integer ipv4;
    public Integer prefixLength;
    public Integer gateway;
    public String transport;
    public String selfMac;
    public final List<String> dns = new ArrayList<>();
    public final List<String> notes = new ArrayList<>();
    /** Which API the values came from, for the UI and the docs. */
    public String source;

    public String subnet() {
        if (ipv4 == null || prefixLength == null) return null;
        return Ipv4.format(ipv4 & Ipv4.mask(prefixLength)) + "/" + prefixLength;
    }

    public String suggestedRange() {
        if (ipv4 == null || prefixLength == null) return null;
        return IpRange.suggest(ipv4, prefixLength);
    }

    public Map<String, Object> toMap() {
        Map<String, Object> m = new LinkedHashMap<>();
        m.put("available", available);
        m.put("interface", interfaceName);
        m.put("ipv4", ipv4 == null ? null : Ipv4.format(ipv4));
        m.put("prefixLength", prefixLength);
        m.put("subnet", subnet());
        m.put("gateway", gateway == null ? null : Ipv4.format(gateway));
        m.put("transport", transport);
        m.put("dns", dns);
        m.put("selfMac", selfMac);
        m.put("suggestedRange", suggestedRange());
        m.put("source", source);
        m.put("notes", notes);
        return m;
    }
}
