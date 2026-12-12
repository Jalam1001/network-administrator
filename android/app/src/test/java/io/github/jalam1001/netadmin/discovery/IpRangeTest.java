package io.github.jalam1001.netadmin.discovery;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertTrue;

import java.io.File;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.util.List;

import org.junit.Test;

/** Runs the shared range vectors (tests/range-vectors.txt) against the Java parser. */
public class IpRangeTest {

    static File vectors() {
        // Gradle runs unit tests from android/app; the repository root is two levels up.
        for (String p : new String[]{"../../tests/range-vectors.txt", "tests/range-vectors.txt"}) {
            File f = new File(p);
            if (f.isFile()) return f;
        }
        throw new AssertionError("tests/range-vectors.txt not found from " + new File(".").getAbsolutePath());
    }

    @Test
    public void sharedVectors() throws Exception {
        List<String> lines = Files.readAllLines(vectors().toPath(), StandardCharsets.UTF_8);
        int n = 0;
        for (String line : lines) {
            if (line.trim().startsWith("#") || line.trim().isEmpty()) continue;
            int bar = line.indexOf('|');
            String input = line.substring(0, bar);
            String want = line.substring(bar + 1).trim();
            String got;
            try {
                IpRange r = IpRange.parse(input);
                got = "ok " + Ipv4.format((int) r.first) + " " + Ipv4.format((int) r.last) + " " + r.count();
            } catch (IpRange.Invalid e) {
                got = "err " + e.code;
            }
            assertEquals("input [" + input + "]", want, got);
            n++;
        }
        assertTrue("only " + n + " vectors", n >= 30);
    }

    @Test
    public void suggestion() {
        int a = (int) (long) Ipv4.parse("192.168.1.77");
        assertEquals("192.168.1.0/24", IpRange.suggest(a, 24));
        assertEquals("192.168.1.0/24", IpRange.suggest(a, 16)); // too big: the /24 around the device
        assertEquals("192.168.0.0/22", IpRange.suggest(a, 22));
        assertEquals("192.168.1.64/27", IpRange.suggest(a, 27));
        assertEquals(null, IpRange.suggest((int) (long) Ipv4.parse("100.70.1.2"), 24));
    }
}
