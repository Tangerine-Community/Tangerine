package org.tangerinecentral.migration;

import android.app.Activity;
import android.content.ClipData;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.content.pm.Signature;
import android.content.pm.SigningInfo;
import android.net.Uri;
import android.os.Build;

import androidx.core.content.FileProvider;

import org.apache.cordova.CallbackContext;
import org.apache.cordova.CordovaPlugin;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.io.File;
import java.security.MessageDigest;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import java.util.concurrent.atomic.AtomicInteger;

/**
 * Gate for a migration call from a newer Tangerine app. Runs before the page loads; a refused call
 * finishes the activity with RESULT_CANCELED. A verified call is exposed to JS through getSession,
 * and JS answers with complete or cancel.
 */
public class MigrationPlugin extends CordovaPlugin {
  public static final String ENTRY = "org.tangerinecentral.migration.MigrationEntry";
  public static final int NATIVE_PROTOCOL = 1;
  static final Set<String> ALLOWED = new HashSet<>(Arrays.asList("org.tangerinecentral.app", "org.tangerinecentral.tangerine"));
  static final int MAX_RESULT_CHARS = 400 * 1024;
  static final int MAX_ARGS_CHARS = 64 * 1024;
  static final String EXPORT_DIR = "migration-export";
  private static final AtomicInteger LIVE = new AtomicInteger();

  private boolean counted;
  private boolean refused;
  private MigrationSlip session;
  private String callerPackage;
  private String op;
  private String expectedGroupId;
  private String callArgs;

  @Override
  protected void pluginInitialize() {
    LIVE.incrementAndGet();
    counted = true;
    evaluate(cordova.getActivity().getIntent());
  }

  @Override
  public void onNewIntent(Intent intent) {
    if (session != null) refuse("interrupted");
  }

  @Override
  public void onDestroy() {
    if (counted) LIVE.decrementAndGet();
    counted = false;
  }

  @Override
  public Boolean shouldAllowNavigation(String url) {
    return refused ? Boolean.FALSE : null;
  }

  private void evaluate(Intent intent) {
    session = null;
    boolean viaEntry = intent != null && intent.getComponent() != null && ENTRY.equals(intent.getComponent().getClassName());
    if (!viaEntry) return;
    Activity activity = cordova.getActivity();
    activity.setResult(Activity.RESULT_CANCELED);
    String caller = activity.getCallingPackage();
    MigrationGate.Decision d = MigrationGate.decide(true, caller, ALLOWED, signerHashes(caller),
        intent.getByteArrayExtra("slip"), intent.getByteArrayExtra("slipSig"), MigrationKeys.pinned(),
        preferences.getString("TangerineMigrationHost", ""), LIVE.get());
    if (!d.ok) {
      refuse(d.error);
      return;
    }
    String args = intent.getStringExtra("args");
    if (args != null && args.length() > MAX_ARGS_CHARS) {
      refuse("args too large");
      return;
    }
    session = d.slip;
    callerPackage = caller;
    op = intent.getStringExtra("op");
    expectedGroupId = intent.getStringExtra("expectedGroupId");
    callArgs = args;
  }

  /**
   * @param pkg caller package
   * @returns lowercase hex SHA-256 of each current signer, or null when unreadable
   */
  private List<String> signerHashes(String pkg) {
    if (pkg == null) return null;
    try {
      PackageManager pm = cordova.getActivity().getPackageManager();
      Signature[] signers;
      if (Build.VERSION.SDK_INT >= 28) {
        SigningInfo info = pm.getPackageInfo(pkg, PackageManager.GET_SIGNING_CERTIFICATES).signingInfo;
        if (info == null) return null;
        signers = info.getApkContentsSigners();
      } else {
        PackageInfo pi = pm.getPackageInfo(pkg, PackageManager.GET_SIGNATURES);
        signers = pi.signatures;
      }
      if (signers == null) return null;
      List<String> out = new ArrayList<>();
      for (Signature s : signers) out.add(hex(MessageDigest.getInstance("SHA-256").digest(s.toByteArray())));
      return out;
    } catch (Exception e) {
      return null;
    }
  }

  private static String hex(byte[] bytes) {
    StringBuilder sb = new StringBuilder();
    for (byte b : bytes) sb.append(String.format("%02x", b));
    return sb.toString();
  }

  private void refuse(String error) {
    refused = true;
    session = null;
    Activity activity = cordova.getActivity();
    activity.runOnUiThread(() -> {
      Intent r = new Intent();
      r.putExtra("error", error);
      activity.setResult(Activity.RESULT_CANCELED, r);
      activity.finish();
    });
  }

  /** The caller that started this session is still the caller, with the same signer. */
  private boolean callerStillValid() {
    String now = cordova.getActivity().getCallingPackage();
    List<String> signers = signerHashes(now);
    return session != null && callerPackage.equals(now) && signers != null && signers.size() == 1
        && signers.get(0).equals(session.certSha256);
  }

  @Override
  public boolean execute(String action, JSONArray args, CallbackContext cb) throws JSONException {
    switch (action) {
      case "getSession":
        cb.success(sessionJson());
        return true;
      case "complete":
        complete(args.optString(0, "{}"), args.isNull(1) ? null : args.optString(1, null), cb);
        return true;
      case "cancel":
        if (session == null) { cb.error("no migration session"); return true; }
        refuse(args.optString(0, "cancelled"));
        cb.success();
        return true;
      default:
        return false;
    }
  }

  private JSONObject sessionJson() throws JSONException {
    JSONObject o = new JSONObject();
    o.put("nativeProtocol", NATIVE_PROTOCOL);
    o.put("verified", session != null);
    if (session != null) {
      o.put("op", op == null ? JSONObject.NULL : op);
      o.put("expectedGroupId", expectedGroupId == null ? JSONObject.NULL : expectedGroupId);
      o.put("args", callArgs == null ? JSONObject.NULL : callArgs);
      o.put("callerPackage", callerPackage);
      o.put("serial", session.serial);
      o.put("certSha256", session.certSha256);
    }
    return o;
  }

  private void complete(String resultJson, String fileName, CallbackContext cb) {
    if (session == null) { cb.error("no migration session"); return; }
    if (!callerStillValid()) { refuse("caller changed"); cb.error("caller changed"); return; }
    if (resultJson.length() > MAX_RESULT_CHARS) { refuse("result too large"); cb.error("result too large"); return; }
    Activity activity = cordova.getActivity();
    Intent r = new Intent();
    r.putExtra("result", resultJson);
    if (fileName != null) {
      try {
        Context ctx = activity.getApplicationContext();
        File dir = new File(ctx.getFilesDir(), EXPORT_DIR).getCanonicalFile();
        File f = new File(dir, fileName).getCanonicalFile();
        if (!dir.equals(f.getParentFile()) || !f.isFile()) throw new SecurityException("bad export file");
        Uri uri = FileProvider.getUriForFile(ctx, ctx.getPackageName() + ".migration.provider", f);
        r.setData(uri);
        r.setClipData(ClipData.newRawUri("", uri));
        r.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
      } catch (Exception e) {
        refuse("export file refused");
        cb.error("export file refused");
        return;
      }
    }
    session = null;
    activity.runOnUiThread(() -> {
      activity.setResult(Activity.RESULT_OK, r);
      activity.finish();
    });
    cb.success();
  }
}
