# Sync settings

!!! warning "Existing groups: switch to Improved to use the current security and sync settings"
    Groups created before v3.50 stay on **As Is** after an upgrade and keep working as before.
    Switching to **Improved** cannot be undone.

    1. Ask users to sync.
    2. Open **Configure → Sync → Sync Setup** and change **Mode** from **As Is** to **Improved**. Under
       **Registration**, **Closed** is already selected: choose **Open** if users may upload without
       approval. Tick **I understand this is irreversible**, then press **Save**.
    3. Release the group straight away. Ask users to update the app and sign in.

    Until a tablet is updated it cannot upload, but its records stay safe on the tablet. After the
    update, an **Open** group uploads at once. In a **Closed** group, press **Confirm** for each user
    first.

    Before, on **As Is**:

    <img src="../media/sync-setup-as-is.jpg" alt="Sync Setup of an existing group: Mode is set to As Is" width="570">

    Switching to **Improved**:

    <img src="../media/sync-setup-switch-improved.jpg" alt="Sync Setup with Mode changed to Improved: the warning that this cannot be undone, and its checkbox" width="570">

    See [Sync Setup](#sync-setup) and [Form Sync](#form-sync) below for the settings, and
    [Improved Devices](improved-devices.md) to confirm users.

!!! note "Internet during registration"
    In an **Open** group, a person without a code can register on the tablet without internet.
    Registering with a code **always** needs internet, so in a **Closed** group the tablet must be online.
    See [Registering offline](#registering-offline).

The Sync settings decide how tablets in a group register, what they upload, and what they download.
Open them from **Configure → Sync**. The page has three parts:

- **Sync Setup**: the sync mode, registration and what trusted users download, for the whole group.
- **Form Sync**: which forms come back down to tablets.
- **Improved Devices**: approve, lock or block users. See [Improved Devices](improved-devices.md).

## Who can upload and download

For groups on **Improved** sync. A person who registers with a Personal QR, or with a matching
Claim-by-field value, is trusted at once. Everyone else is trusted only after an admin presses
**Confirm** on [Improved Devices](improved-devices.md).

To open these tables from the editor, select the **?** beside **Registration** on the Sync Setup page.

### Closed group

Only a Personal QR is trusted by default. Generic QR users cannot upload or download until an admin
presses **Confirm**.

| Closed group | Trust after registering | Upload | Download |
|---|---|---|---|
| **Personal QR** | Trusted at once | Yes | Yes, as set in **Sync once trusted** |
| **Generic QR** | Not confirmed | No | No |
| **Generic QR, after Confirm** | Trusted | Yes | Yes, as set in **Sync once trusted** |
| **No code or wrong code** | Registration refused | No | No |

### Open group

Everyone who registers can upload at once. Only trusted users can download, and only the records they
collected.

| Open group | Trust after registering | Upload | Download |
|---|---|---|---|
| **Personal QR** | Trusted at once | Yes | Own records only, if set in **Sync once trusted** |
| **Generic QR** | Not confirmed | Yes | No |
| **No code** | Not confirmed | Yes | No |
| **Generic QR or no code, after Confirm** | Trusted | Yes | Own records only, if set in **Sync once trusted** |
| **Wrong code** | Tablet refuses the code; the person can correct it or register with no code | No | No |

In both, a locked or blocked user can neither upload nor download. Records that cannot upload yet stay on
the tablet and upload at the next sync after **Confirm**.

## Sync Setup

Nothing is saved until you press **Save**.

### Sync mode

- **As Is** keeps the group's current behaviour: the shared upload token and one-way sync.
- **Improved** turns on two-way sync, registration control and per-user trust.

Moving a group to Improved cannot be undone. Once the group is saved as Improved, the Sync mode box is
no longer shown.

### Registration: Open or Closed

The page shows two cards side by side: **Registration** on the left, and **Personal and Generic QR
code registration** on the right.

**Open (no PII collected)**: anyone can register, with or without a code. A person who registers with
a personal code is trusted at once. Everyone else can upload, and downloads records only after you
press **Confirm** for them on [Improved Devices](improved-devices.md). In an Open group a trusted user
gets back at most the records they collected, never records by location. Choose Closed to sync by
location.

<img src="../media/sync-setup-open.jpg" alt="Sync Setup with Open registration: the Registration card and the QR card" width="570">

**Closed (PII collected)**: a code is required to register.

In both, choose what a user downloads once trusted in **Sync once trusted**:

| Choice | What tablets do |
|---|---|
| **Upload only** | Upload records to the server. Nothing comes back down. |
| **Upload + download own records** | Upload records, and download the records the user collected. |
| **Upload + download by location** | Upload records, and download the records at the user's locations. Closed groups only. |

<img src="../media/sync-setup-closed.jpg" alt="Sync Setup with Closed registration: Registration card and QR card side by side" width="570">

⚠️ For downloads to work, turn on **Download** for the forms in [Form Sync](#form-sync). If no form is
turned on, no records come down to tablets, not even the user's own. The page shows this message.

### Generic QR and Personal QR codes

A group can use both kinds of code at the same time. In a Closed group a code is required; in an Open
group it is optional.

- **Generic QR**: one code for the whole group, for people with no profile yet. Type a code or press
  **Generate**, then print or show the QR. A person who registers with it is **untrusted** until you
  press **Confirm** for them on [Improved Devices](improved-devices.md). In an Open group they can
  upload, but not download. In a Closed group nothing uploads or downloads: their records stay on the
  tablet and the sync shows an error. This is true for every **Sync once trusted** choice. Change the code to stop the old one working; leave it empty if only
  personal codes may register.
- **Personal QR codes**: one code per person, for people you created. A person who registers with it
  is **trusted at once**. Create the people first, by a Roster import or by creating accounts, then
  give each person their Personal QR.
- **Claim-by-field (optional)**: the name of a user-profile input (for example `phone`). A person
  registering types their value (their phone number, say), and it is matched against the profiles you
  created. A match is trusted at once. Leave it blank to switch it off.

If a person presents both a personal code and the generic code, the personal code wins and they are
trusted.

Press **Check who has a QR code** at the end of the QR card to see every person below the two cards:
who has no code yet, who was given one but has not used it, who used it, and which values are shared by
two people (neither can register until each has their own). From there you can create, replace, print
or back up codes. Each code is shown once; a lost code is replaced, never recovered.

<img src="../media/sync-setup-qr-results.jpg" alt="Check who has a QR code: the list opens below both cards" width="570">

### Create, replace and back up codes

The list below the cards has tabs: **Everyone**, **No code yet**, **Given out, not used**, **Used**,
**Revoked** and **Duplicate value**.

- **Filter** by name, value or place. **On a device** narrows the list to **Everyone**,
  **Confirmed (registered)** or **Not yet registered**. **Location** narrows it to one place.
- **Back up all live codes** downloads every live code in the group as a CSV. Keep the file safe: anyone
  holding it can register as those people.
- Tick the people who need a code. These switches change what happens:
    - **Replace codes that were given out but not used yet (lost or unprinted slips)**: the old code stops
      working at once.
    - **Also replace codes that were already used**: lets a registered person register again on another
      device. For one person, allow a second device on [Improved Devices](improved-devices.md) instead.
    - **Use each person's** *field* **from their profile as their code, instead of a random one**: shown
      when **Claim-by-field** is set. Such a value is easier to guess than a random code.
    - **Only people imported from the roster**: skips people who registered themselves or were added by
      hand.
- Tick **I am ready to print and hand these out**, then click **Create codes for** *N* **people** (or
  **Replace codes for** *N* **people**).
- **Print** the new codes or **Download CSV**. Each code is shown once.

See [Registration and login](../../data-collector/registration.md) for what the user sees on the tablet.

### What the tablet shows

- **Open group**: registration starts at the code step. A person with no code turns on **I don't have a
  code** and continues.
- **Closed group**: registration starts at the code step, and there is no way to register without a
  code.
- **Every group**: each registration screen has **I already have an account — sign in**.

<img src="../../../data-collector/media/register-no-code.png" alt="Tablet registration in an Open group: the code step with I don't have a code turned on, and the sign-in link" width="300">

### Registering offline

Online, the tablet always follows the setting on the server. Offline, it follows the setting in the
release it is running:

| The tablet's release says | Offline | Online |
|---|---|---|
| **Open** | Can register **without a code only**, on that tablet only. A typed code needs a connection. If the group is still Open, the account settles once the tablet is online. | Follows the server. |
| **Closed** | Cannot register. The tablet says it needs a connection and creates nothing. | Follows the server. |

- **Changing Open to Closed:** release the app again right after you save. A tablet that is offline
  and still runs the old release treats the group as Open, and can register a person on that tablet
  only. When the tablet comes online, the server refuses that registration: the person cannot sync,
  and their records stay on that tablet. Ask them to register again with a code.
- **Changing Closed to Open:** no action needed. An offline tablet asks for a code until it goes
  online, then shows the Open screen.

## Form Sync

Open **Configure → Sync → Form Sync**. Every form in the group has one box, **Download**.

⚠️ **If no form is turned on, no records come down to tablets, not even the user's own.** Turn on
Download for each form whose records should come back. Uploading always works, on or off. In a group
upgraded from v3.32 most forms are off, and a new form starts off.

| Download | What tablets get |
|---|---|
| **Off** | The form's records are uploaded and never come back down. |
| **On** | The form's records come back down to the users who may have them (see the next table). |

A form being on is not enough by itself. The user must also be confirmed, and gets only:

| Records | When |
|---|---|
| At the user's own locations | The user is set to **Upload + download by location**, in a Closed group |
| Collected by the user | **Sync records created by this user** is on |
| Collected at a location | The location is marked **Collected here** in the user's sync scope, in a Closed group |
| Assigned to the user | By the roster, in a Closed group |

Records of other locations never come down: the server always limits a form to the user's locations.
A record saved without a location reaches only the user who collected it, the users it is assigned to
and those with **Collected here** for the place it was collected.

**User profiles** cannot be set to Download: a tablet already receives the profile of the person signed
in on it. If a group has it on, the screen shows a warning with a **Switch off** button.

## A user's sync scope

Open **Deploy → Device users**, choose a user, then **Sync scope**. There you set:

- the user's **locations**, and for each one **Upload only** or **Upload + download by location**, and
  whether it includes the locations below it;
- **Sync records created by this user (any location)**: recommended. It lets the user get their own
  records back on a new tablet.

⚠️ For downloads to work, turn on **Download** for the forms in [Form Sync](#form-sync). If no form is
turned on, no records come down to tablets, not even the user's own. The page shows this message.

In an Open group, the locations are saved but not used: the user gets only their own records. The
page says so. The locations take effect when you switch the group to Closed.

## When a change reaches tablets

- **Form Sync**, and a user's **trust or sync scope**: at the tablet's next sync. No release needed.
- **Sync Setup**: the server applies it at the next sync. The tablet's own screens (sign-in,
  registration) follow it only after the next release of the group.

## See also

- [Improved Devices](improved-devices.md)
- [User management](user-management.md)
- [Registration and login](../../data-collector/registration.md)
- Administrators and developers: [How improved sync works](../../developer/improved-sync.md#configuration-what-is-set-where)
