# Form Library

Copy a ready-made form into your group from the central forms library. The copy is yours: later
changes in the library do not reach it.

The screen is under **Author › Form Library** in a group where an administrator has enabled the
**form-sharing** module.

## Permissions

| Permission | Lets a user |
|---|---|
| `can_view_shared_forms` | see the library connection, browse forms, preview one and open its library entry |
| `can_copy_shared_forms` | copy a form into the group (together with `can_manage_forms`) |
| `can_manage_form_sharing` | enter or replace the group's library key |

The screen shows only what you can do: without the permission, **Enter key**, **Replace key** and
**Copy** are hidden.

## Connect with your library key

The library is set by the site administrator in `config.sh`; a group cannot add or remove a
connection. The Library section links to the library site and to its free sign-up page. To
connect, register on the library site, create a key in your account there, then on
this screen press **Add key** (**Enter key** on a connection that has no key yet), paste it and
press **Save key**. The library checks the key first;
if it refuses it, nothing is stored. Entering the key again also refreshes where the library serves
files from, so copies keep working if the library moves them. Every call to the library needs a key;
without one the connection shows "No key yet". Needs `can_manage_form_sharing`.

<img src="../media/form-library-connect.png" alt="Form Library with no key yet: links to the library and Add key" width="700">

The key is stored encrypted on the server and is never shown again or sent to a browser. The
connection shows when the key expires. Library keys rotate: before the date, get the new key from
the library site and press **Replace key**, so forms copied through it keep their link. If the
library refuses the new key, the old key stays. A key past its date is marked **expired**.

For the site administrator, in `config.sh`:

Both settings can stay empty: the server then uses the Tangerine Central library and its signing
key, which is built into the server.

- `T_FORM_SHARING_LIBRARY_URL`: the library's address. Empty means
  `https://library.tangerinecentral.org`.
- `T_FORM_SHARING_LIBRARY_SIGNING_KEY`: the library's signing public key (PEM on one line, `\n`
  for each line break). Every form is checked against it before a preview or copy, and a form the
  library did not sign with it is refused. Empty means the built-in Tangerine Central key. Set it
  only for another library, or after the library replaces its key: copy the `publicKeyPem` value
  by hand from `https://<library>/.well-known/tangerine-signing-keys.json`. When the
  library changes its signing key, change this setting and restart; groups do nothing.

When you renew your key on the library site, the library shortens the old key's life. If the
library later refuses the key or says it has expired, the screen tells you so and reminds you to
enter the new key in this connection with **Replace key**.

Each call to the library tells it this server's address and the group's id (not its name), so the
library can see which sites and groups use which forms.

## Browse and read a form

Choose **Browse** on a connection, filter by country, year, language, tags or text, and press
**Preview**. The preview is a print-out, not a working form: the form is never run on this screen.
It shows:

- the version, licence, signature status (the library's signature covers the form files and licence, not the title or description) and files;
- every section and question, with its options;
- every script the form runs, exactly as written. A script that only calls Tangerine's own helpers
  (`getValue`, `inputEnable`, `itemDisable`, `skip`, ...) or checks a value (`input.value`,
  `input.value.length`, `inputs.q1.value`) is shown plainly. Anything else is marked **review**,
  with the reason.
- any element this server does not define. These do not stop the copy: a group's custom app or
  content set may provide them. Check they exist in your group before you list the form.

If the form cannot be copied, the print-out says why, for example a `<script>` element, an
`onclick`-style handler, or a form larger than this server's limit.

**View PDF in library** appears on a form the library has PDFs for (a print-out, report, article or study). It opens the form's page on the library site in a new tab, where you sign in with your library account to open them.

## Copy a form

Press **Copy here** and confirm. The form arrives **unlisted**: it is not on tablets yet. Read its
scripts, then list it from **Forms** and release the app when you are ready.

The copy takes only a plain title, description and index settings from the library catalogue, which is not signed. Custom search templates are not copied; set them in the editor if you need them.

If the form id is already used in your group, the copy gets a new id. Its pictures and sounds are
stored with the form's id in front of their names, so they never replace your own.

### New version

A form this group copied earlier shows **New version** in the list when the library has a newer one,
with the version this group has. Nothing changes by itself. Press **Copy here** to get the new
version: it arrives as a separate, unlisted form, and the earlier copy and its data stay as they are.

## Size limit

A copy, with all its media, may be at most 350 MB. A larger form is refused before anything is
downloaded. A site administrator can change this with `T_FORM_SHARING_MAX_COPY_BYTES` (in bytes) in
config.sh, then restart with `./start.sh`.

## While someone is editing

A copy adds the form to the group's form list, and the editor changes the same list. While anyone
else has the group open in the editor, Copy stops and says who; try again when they are done.
