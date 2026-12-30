# The app's own code uses no reflection, serialization or JNI. Keep line
# numbers for crash reports.
-keepattributes SourceFile,LineNumberTable

# Remote Administration (v0.8.0): JSch picks its ciphers, key exchanges and
# signatures by class name at run time, so its classes are kept whole. The
# Bouncy Castle classes those use are kept by R8 through their references.
-keep class com.jcraft.jsch.** { *; }
# Optional parts of JSch that the app does not use (logging bridges, Unix
# sockets, Kerberos, JNA): not on Android, never called.
-dontwarn org.slf4j.**
-dontwarn org.apache.logging.log4j.**
-dontwarn org.newsclub.net.unix.**
-dontwarn com.sun.jna.**
-dontwarn org.ietf.jgss.**
-dontwarn javax.annotation.**
-dontwarn com.jcraft.jsch.**
# Bouncy Castle's JCA provider classes refer to JDK classes Android lacks; the app uses only its lightweight API.
-dontwarn org.bouncycastle.**
