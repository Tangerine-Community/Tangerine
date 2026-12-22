import org.tangerinecentral.migration.MigrationGate;
import org.tangerinecentral.migration.MigrationKeys;
import org.tangerinecentral.migration.MigrationSlip;

import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Paths;
import java.security.KeyPair;
import java.security.KeyPairGenerator;
import java.security.PublicKey;
import java.security.Signature;
import java.security.spec.ECGenParameterSpec;
import java.util.Arrays;
import java.util.Collections;
import java.util.HashSet;
import java.util.List;
import java.util.Set;

/**
 * Plain-Java checks for the slip parser and the caller gate; run with `java -ea` (see run-tests.sh).
 * @param args args[0] = openssl-signed slip file, args[1] = its DER signature, args[2] = PEM public key
 */
public class MigrationGateTest {
  static final String CALLER = "org.tangerinecentral.app";
  static final String CERT = "ab".repeat(32);
  static final Set<String> ALLOWED = new HashSet<>(Arrays.asList(CALLER, "org.tangerinecentral.tangerine"));
  static int passed = 0;

  public static void main(String[] args) throws Exception {
    KeyPair kp = newKey();
    List<PublicKey> keys = Collections.singletonList(kp.getPublic());
    byte[] slip = slip(CALLER, CERT, "pro.test", "0001");
    byte[] sig = sign(kp, slip);

    MigrationGate.Decision ok = decide(slip, sig, keys, CALLER, Collections.singletonList(CERT), "pro.test", 1, true);
    check("admits a signed slip for this caller, signer and host", ok.ok && ok.slip.serial.equals("0001"));

    check("admits a * server slip", decide(slip(CALLER, CERT, "*", "2"), sign(kp, slip(CALLER, CERT, "*", "2")), keys, CALLER, Collections.singletonList(CERT), "other.host", 1, true).ok);
    check("admits a host listed among several", decide(slip(CALLER, CERT, "a.org,pro.test", "3"), sign(kp, slip(CALLER, CERT, "a.org,pro.test", "3")), keys, CALLER, Collections.singletonList(CERT), "pro.test", 1, true).ok);

    refuses("not via the migration entry", decide(slip, sig, keys, CALLER, Collections.singletonList(CERT), "pro.test", 1, false), "not a migration entry");
    refuses("plain startActivity (no calling package)", decide(slip, sig, keys, null, Collections.singletonList(CERT), "pro.test", 1, true), "for-result call required");
    refuses("caller not on the list", decide(slip, sig, keys, "com.evil.app", Collections.singletonList(CERT), "pro.test", 1, true), "caller not allowed");
    refuses("a second live instance", decide(slip, sig, keys, CALLER, Collections.singletonList(CERT), "pro.test", 2, true), "app busy, close Tangerine and retry");
    refuses("a missing slip", decide(null, sig, keys, CALLER, Collections.singletonList(CERT), "pro.test", 1, true), "invalid slip");
    refuses("a signature by another key", decide(slip, sign(newKey(), slip), keys, CALLER, Collections.singletonList(CERT), "pro.test", 1, true), "invalid slip");
    refuses("a tampered slip", decide(slip(CALLER, CERT, "*", "0001"), sig, keys, CALLER, Collections.singletonList(CERT), "pro.test", 1, true), "invalid slip");
    refuses("a raw r||s signature", decide(slip, rawSig(sig), keys, CALLER, Collections.singletonList(CERT), "pro.test", 1, true), "invalid slip");
    byte[] other = slip("org.tangerinecentral.tangerine", CERT, "pro.test", "4");
    refuses("a slip for another package", decide(other, sign(kp, other), keys, CALLER, Collections.singletonList(CERT), "pro.test", 1, true), "slip package mismatch");
    refuses("a different signer", decide(slip, sig, keys, CALLER, Collections.singletonList("cd".repeat(32)), "pro.test", 1, true), "caller signer mismatch");
    refuses("several signers", decide(slip, sig, keys, CALLER, Arrays.asList(CERT, CERT), "pro.test", 1, true), "caller signer mismatch");
    refuses("unknown signers", decide(slip, sig, keys, CALLER, null, "pro.test", 1, true), "caller signer mismatch");
    refuses("a slip for another server", decide(slip, sig, keys, CALLER, Collections.singletonList(CERT), "other.host", 1, true), "slip not for this server");
    refuses("an empty own host with a named-server slip", decide(slip, sig, keys, CALLER, Collections.singletonList(CERT), "", 1, true), "slip not for this server");

    parseRefuses("a wrong tag", "TMIG2\n" + CALLER + "\n" + CERT + "\n*\n1");
    parseRefuses("an extra field", "TMIG1\n" + CALLER + "\n" + CERT + "\n*\n1\nx");
    parseRefuses("a trailing newline", "TMIG1\n" + CALLER + "\n" + CERT + "\n*\n1\n");
    parseRefuses("an upper-case cert hash", "TMIG1\n" + CALLER + "\n" + CERT.toUpperCase() + "\n*\n1");
    parseRefuses("a short cert hash", "TMIG1\n" + CALLER + "\n" + "ab" + "\n*\n1");
    parseRefuses("an empty server", "TMIG1\n" + CALLER + "\n" + CERT + "\na.org,\n1");
    parseRefuses("an empty serial", "TMIG1\n" + CALLER + "\n" + CERT + "\n*\n");
    parseRefuses("an oversize slip", "TMIG1\n" + CALLER + "\n" + CERT + "\n" + "a".repeat(5000) + "\n1");

    List<PublicKey> pinned = MigrationKeys.pinned();
    check("pins two P-256 keys", pinned.size() == 2 && pinned.get(0).getAlgorithm().equals("EC"));

    if (args.length == 3) {
      byte[] osSlip = Files.readAllBytes(Paths.get(args[0]));
      byte[] osSig = Files.readAllBytes(Paths.get(args[1]));
      PublicKey osKey = MigrationKeys.fromPem(new String(Files.readAllBytes(Paths.get(args[2])), StandardCharsets.US_ASCII));
      MigrationSlip parsed = MigrationSlip.verify(osSlip, osSig, Collections.singletonList(osKey));
      check("verifies an openssl-signed DER slip", parsed != null && parsed.packageName.equals(CALLER));
    }
    System.out.println("PASS " + passed);
  }

  static MigrationGate.Decision decide(byte[] slip, byte[] sig, List<PublicKey> keys, String caller, List<String> signers, String host, int live, boolean viaEntry) {
    return MigrationGate.decide(viaEntry, caller, ALLOWED, signers, slip, sig, keys, host, live);
  }

  static void refuses(String name, MigrationGate.Decision d, String error) {
    check("refuses " + name + " (" + error + ")", !d.ok && error.equals(d.error));
  }

  static void parseRefuses(String name, String text) {
    check("parse refuses " + name, MigrationSlip.parse(text.getBytes(StandardCharsets.UTF_8)) == null);
  }

  static void check(String name, boolean cond) {
    if (!cond) throw new AssertionError("FAIL: " + name);
    passed++;
    System.out.println("ok - " + name);
  }

  static byte[] slip(String pkg, String cert, String servers, String serial) {
    return ("TMIG1\n" + pkg + "\n" + cert + "\n" + servers + "\n" + serial).getBytes(StandardCharsets.UTF_8);
  }

  static KeyPair newKey() throws Exception {
    KeyPairGenerator g = KeyPairGenerator.getInstance("EC");
    g.initialize(new ECGenParameterSpec("secp256r1"));
    return g.generateKeyPair();
  }

  static byte[] sign(KeyPair kp, byte[] data) throws Exception {
    Signature s = Signature.getInstance("SHA256withECDSA");
    s.initSign(kp.getPrivate());
    s.update(data);
    return s.sign();
  }

  /** Re-encodes a DER ECDSA signature as raw 64-byte r||s. */
  static byte[] rawSig(byte[] der) {
    int rLen = der[3];
    byte[] r = Arrays.copyOfRange(der, 4, 4 + rLen);
    int sLen = der[5 + rLen];
    byte[] s = Arrays.copyOfRange(der, 6 + rLen, 6 + rLen + sLen);
    byte[] out = new byte[64];
    System.arraycopy(r, Math.max(0, r.length - 32), out, 32 - Math.min(32, r.length), Math.min(32, r.length));
    System.arraycopy(s, Math.max(0, s.length - 32), out, 64 - Math.min(32, s.length), Math.min(32, s.length));
    return out;
  }
}
