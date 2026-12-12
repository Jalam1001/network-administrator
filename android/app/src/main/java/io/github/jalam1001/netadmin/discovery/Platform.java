package io.github.jalam1001.netadmin.discovery;

/** The few things the discovery engine needs from the operating system. */
public interface Platform {
    NetworkInfo networkInfo();

    /** Hold whatever the platform needs to receive multicast. Close to release. */
    AutoCloseable multicastLock();

    /** Short platform label for results, e.g. "Android 14 (API 34)". */
    String label();
}
