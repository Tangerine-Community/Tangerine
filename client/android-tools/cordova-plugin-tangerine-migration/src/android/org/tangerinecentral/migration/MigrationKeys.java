package org.tangerinecentral.migration;

import java.security.KeyFactory;
import java.security.PublicKey;
import java.security.spec.X509EncodedKeySpec;
import java.util.ArrayList;
import java.util.Base64;
import java.util.List;

/** Central Tangerine migration public keys (primary, backup) pinned in the app. */
public final class MigrationKeys {
  static final String PRIMARY =
      "MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAE+2Ff6OZbRBSK5sn3+H7FXGcaMiHO"
      + "HWugZV01NwRtfzOLaIPy2YBr/FS+0YOt4XXSnngv6WshsS1maDjwqGkQTw==";
  static final String BACKUP =
      "MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEAPhbFDtVkPhW+qWxxIYfd24wPrlU"
      + "8xGtq2Q55fFW+/MSpQcVnJVGR30X8ncQK01BwCPMFRP0Dtm7RZv7pezNVA==";

  private MigrationKeys() {}

  /** @returns the pinned keys, primary first */
  public static List<PublicKey> pinned() {
    List<PublicKey> keys = new ArrayList<>();
    keys.add(fromPem(PRIMARY));
    keys.add(fromPem(BACKUP));
    return keys;
  }

  /**
   * @param pem a PEM public key, or its base64 body alone
   * @returns the EC public key
   */
  public static PublicKey fromPem(String pem) {
    String body = pem.replaceAll("-----[A-Z ]+-----", "").replaceAll("\\s", "");
    try {
      return KeyFactory.getInstance("EC").generatePublic(new X509EncodedKeySpec(Base64.getDecoder().decode(body)));
    } catch (Exception e) {
      throw new IllegalStateException("bad migration key", e);
    }
  }
}
