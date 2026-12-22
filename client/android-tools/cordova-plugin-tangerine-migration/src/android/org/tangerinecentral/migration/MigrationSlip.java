package org.tangerinecentral.migration;

import java.nio.charset.StandardCharsets;
import java.security.PublicKey;
import java.security.Signature;
import java.util.Arrays;
import java.util.Collections;
import java.util.List;
import java.util.regex.Pattern;

/**
 * A migration permission slip: exact bytes "TMIG1\n<package>\n<certSha256hex>\n<servers>\n<serial>",
 * signed (DER ECDSA P-256, SHA-256) by a central Tangerine key.
 */
public final class MigrationSlip {
  public static final int MAX_BYTES = 4096;
  private static final Pattern PACKAGE = Pattern.compile("[a-z][a-z0-9_]*(\\.[a-z][a-z0-9_]*)+");
  private static final Pattern CERT = Pattern.compile("[0-9a-f]{64}");
  private static final Pattern HOST = Pattern.compile("[a-z0-9.-]{1,253}(:[0-9]{1,5})?");
  private static final Pattern SERIAL = Pattern.compile("[A-Za-z0-9-]{1,64}");

  public final String packageName;
  public final String certSha256;
  public final List<String> servers;
  public final String serial;

  private MigrationSlip(String packageName, String certSha256, List<String> servers, String serial) {
    this.packageName = packageName;
    this.certSha256 = certSha256;
    this.servers = servers;
    this.serial = serial;
  }

  /**
   * Parses the slip strictly: five fields, no trailing newline, every field well formed.
   * @param bytes the slip bytes
   * @returns the slip, or null when malformed
   */
  public static MigrationSlip parse(byte[] bytes) {
    if (bytes == null || bytes.length > MAX_BYTES) return null;
    String[] f = new String(bytes, StandardCharsets.UTF_8).split("\n", -1);
    if (f.length != 5 || !"TMIG1".equals(f[0])) return null;
    if (!PACKAGE.matcher(f[1]).matches() || !CERT.matcher(f[2]).matches() || !SERIAL.matcher(f[4]).matches()) return null;
    List<String> servers;
    if ("*".equals(f[3])) {
      servers = Collections.singletonList("*");
    } else {
      servers = Arrays.asList(f[3].split(",", -1));
      for (String s : servers) if (!HOST.matcher(s).matches()) return null;
    }
    return new MigrationSlip(f[1], f[2], servers, f[4]);
  }

  /**
   * Parses the slip and checks its signature against any of the given keys.
   * @param bytes the slip bytes
   * @param signature DER-encoded ECDSA signature
   * @param keys trusted public keys
   * @returns the slip, or null when malformed or not signed by any key
   */
  public static MigrationSlip verify(byte[] bytes, byte[] signature, List<PublicKey> keys) {
    MigrationSlip slip = parse(bytes);
    if (slip == null || signature == null) return null;
    for (PublicKey key : keys) {
      try {
        Signature s = Signature.getInstance("SHA256withECDSA");
        s.initVerify(key);
        s.update(bytes);
        if (s.verify(signature)) return slip;
      } catch (Exception ignored) {
        // A malformed signature is a refusal, never a crash.
      }
    }
    return null;
  }

  /**
   * @param host this app's server host
   * @returns true when the slip names this host or "*"
   */
  public boolean allowsHost(String host) {
    return servers.contains("*") || (host != null && !host.isEmpty() && servers.contains(host.toLowerCase()));
  }
}
