package org.tangerinecentral.migration;

import java.security.PublicKey;
import java.util.List;
import java.util.Set;

/** Decides whether a migration call may proceed. Pure Java, no Android types. */
public final class MigrationGate {
  public static final class Decision {
    public final boolean ok;
    public final String error;
    public final MigrationSlip slip;

    private Decision(boolean ok, String error, MigrationSlip slip) {
      this.ok = ok;
      this.error = error;
      this.slip = slip;
    }

    static Decision refuse(String error) {
      return new Decision(false, error, null);
    }
  }

  private MigrationGate() {}

  /**
   * @param viaEntry the intent targeted the migration activity-alias
   * @param callingPackage package from getCallingPackage(), null unless started for result
   * @param allowed caller package ids allowed to migrate
   * @param signerSha256 lowercase hex SHA-256 of each current signer of the caller, null if unknown
   * @param slip slip bytes from the intent
   * @param signature DER signature of the slip
   * @param keys pinned central public keys
   * @param ownHost this app's server host
   * @param liveInstances number of live app activities, including this one
   * @returns ok with the slip, or a refusal with the error returned to the caller
   */
  public static Decision decide(boolean viaEntry, String callingPackage, Set<String> allowed, List<String> signerSha256,
                                byte[] slip, byte[] signature, List<PublicKey> keys, String ownHost, int liveInstances) {
    if (!viaEntry) return Decision.refuse("not a migration entry");
    if (callingPackage == null) return Decision.refuse("for-result call required");
    if (!allowed.contains(callingPackage)) return Decision.refuse("caller not allowed");
    if (liveInstances > 1) return Decision.refuse("app busy, close Tangerine and retry");
    MigrationSlip parsed = MigrationSlip.verify(slip, signature, keys);
    if (parsed == null) return Decision.refuse("invalid slip");
    if (!parsed.packageName.equals(callingPackage)) return Decision.refuse("slip package mismatch");
    if (signerSha256 == null || signerSha256.size() != 1 || !signerSha256.get(0).equals(parsed.certSha256)) {
      return Decision.refuse("caller signer mismatch");
    }
    if (!parsed.allowsHost(ownHost)) return Decision.refuse("slip not for this server");
    return new Decision(true, null, parsed);
  }
}
