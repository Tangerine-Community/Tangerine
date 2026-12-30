# Registration and login

This page covers how a user registers on a tablet, logs in, and resets a password. It also shows
administrators how to choose who may register.

## Two kinds of groups

How registration looks depends on the group:

- **Improved groups** use the registration wizard described below. Most new groups are improved.
- **Older groups** show one registration form with a username, a password and a security question,
  followed by the user profile. See [Register on a tablet (older groups)](#register-on-a-tablet-older-groups).

!!! important "Teachers imported with the roster already have an account"
    When your administrator imports teachers with the roster and creates their accounts, each teacher
    already has a username and a first password, and their classes and students are already set up.
    The teacher does not register. On the first screen, tap **I already have an account — sign in**
    (on the login screen: **Already have an account? Sign in on this device →**), sign in with that username and password, and change the password when asked. After the
    first sync, the teacher's classes and students are on the tablet and the teacher can begin
    evaluations. See [Roster](../editor/getting-started-editor/roster.md).

## Register on a tablet (improved groups)

Open the app link and wait until the app has installed. **On a tablet**, add the app to the home screen,
confirm if you are asked, and open it with its icon. **On a computer**, click **Click here to proceed**.

<img src="../media/pwa-installed-tablet.png" alt="The message on a tablet: Application has been installed. Add to homescreen and then open from homescreen." width="300">

Tap **Register**. The wizard has five steps: **Access**, **Your details**, **Password**, **Location** and
**Review**.

### 1. Access

Type the access code your administrator gave you, or scan its QR code. The code is checked online, so
you need an internet connection.

<img src="../media/register-access.png" alt="The Access step" width="300">

In an **open** group you may register without a code: turn on **I don't have a code**. The app shows
"You can still register — an admin will review and activate your account."

<img src="../media/register-no-code.png" alt="Open group: registering without a code" width="300">

In a **closed** group the code is required and there is no **I don't have a code** switch. A wrong code
shows "That code isn't recognized. Check it and try again."

<img src="../media/register-closed-group.png" alt="Closed group: a code is required" width="300">
<img src="../media/register-code-wrong.png" alt="A wrong code is refused" width="300">

### 2. Your details

Choose a **Username**. You use it to log in on this device, and it is the name your team sees. The
**Email** is optional and lets you sign in with your email later.

<img src="../media/register-details.png" alt="The Your details step" width="300">

### 3. Password

Type a password twice. You enter it every time you open the app on this device. Answer the security
question (by default "What is your year of birth?"). The answer lets you reset your password later
without losing your data.

<img src="../media/register-password.png" alt="The Password step" width="300">

### 4. Location

Pick the places you work in, for example your school. They decide which records your tablet receives.

<img src="../media/register-location.png" alt="The Location step" width="300">

### 5. Review

Check your username, your sync locations and your access code, then tap **Register**. Without a code the
review shows "None — needs approval": your account is created on this device and sent for activation.

<img src="../media/register-review.png" alt="The Review step" width="300">

The app confirms with **Registration submitted**. Tap **Start collecting**.

<img src="../media/register-submitted.png" alt="Registration submitted" width="300">

If the group asks for a user profile, fill it in and tap **Submit**. All of this information is attached
to each form you complete.

<img src="../media/user-profile.png" alt="The user profile form" width="300">

!!! note "Waiting for approval"
    **Open group:** a user who registered without a code can collect data and send it at once. The tablet
    receives records only after an administrator confirms the account on the **Improved Devices** page.

    **Closed group:** a user who registered with the group's code can collect data, but the tablet cannot
    send or receive records until an administrator confirms the account. Until then the sync shows "Sync
    unsuccessful, please retry." and the records stay on the tablet. After the confirmation, tap **Sync
    now**. A user with a personal code does not wait.

## Register on a tablet (older groups)

Tap **Register**. Type a username, a password (twice) and the answer to the security question, then tap
**Submit**. "Username Available" shows under the button when nobody in this group uses that name yet.
Then fill in the user profile and tap **Submit**.

<img src="../media/register-older-group.png" alt="The registration form of an older group" width="300">

## Log in

Tangerine may log you out after a reboot or an update. You can also log out from the **⋮** menu with
**Logout**.

To log in, pick your username under **Select your Username**, type your password and tap **Login**.
Logging in does not need an internet connection.

<img src="../media/login.png" alt="The login screen" width="300">

Tangerine also asks for your password once a day: the first time you open the app, or bring it back to
the screen, on a new day. It never asks while a form is open; it waits until you leave the form. If you
just logged in after an update, that login counts for the day.

### The app asks for a code when you log in

In a closed group, a device that is not registered yet shows **One more step for this device** after you
log in. This can happen after an update from an older version. Type the group's code or your personal
code and tap **Register this device**. You need internet.

- With a **personal code**, the tablet can sync at once.
- With the **group's code**, an administrator must confirm you first. Your records stay on the tablet
  until then.

You can tap **Continue without a code** and keep collecting, but your records are not sent.

### Sign in on a new device

You already have an account and use a new or reset tablet? Tap **Already have an account? Sign in on
this device →**, then type your username and password and tap **Sign in**. This step needs internet.

<img src="../media/account-signin.png" alt="Sign in with your account" width="300">

## Reset your password

1. On the login screen tap **Reset Password**.
2. Pick your username.
3. Answer the security question exactly as at registration.
4. Type the new password twice and tap **Submit**.

<img src="../media/reset-password.png" alt="The reset password panel" width="300">

If the reset fails, the answer does not match the one given at registration. Check it and try again.

!!! note
    If you cannot reset your password, ask your administrator. Do not create a second user on the same
    tablet for the same person.

## For administrators: choose who may register

In the editor open **Configure**, then the **Sync** tab, then **Sync Setup**. The group must use
**Improved** sync mode.

On the **Registration** card choose:

| Option | Who may register |
|---|---|
| **Open (no PII collected)** | Anyone, with or without a code. A personal QR code registers that person as trusted. Everyone else can upload at once, but downloads only after you confirm them. |
| **Closed (PII collected)** | Only people with a code: the generic QR code for new people, or a personal QR code for people you created. |

Codes are made on the **Personal and Generic QR code registration** card:

- **Group entry code**: one code for the whole group. Tap **Generate**, then print or show its QR code.
  Leave it empty if only personal codes may register.
- **Personal QR codes**: one code per person, for people imported with the roster or added by hand. Each
  code is shown once, on a printable slip with its QR code. Use **Back up all live codes** to keep a
  copy.

Users who registered without a personal code appear on the
[Improved Devices](../editor/getting-started-editor/improved-devices.md) page as **Not confirmed**. Tap
**Confirm** to let their tablets receive records. In a **closed** group their tablets also cannot upload
until you confirm them.

The security question text is set by the app-config key `securityQuestionText`. See
[Configuration](../editor/advanced-form-programming/configuration.md).
