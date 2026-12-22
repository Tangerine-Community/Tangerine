# Password Policy

The default password policy is in config.defaults.sh. Although you can change it, it is recommended that you have a strong password policy. 

Relevant variables:
- T_PASSWORD_POLICY - The policy, coded in the form of a regular expression.
- T_PASSWORD_RECIPE - Description of the policy, to enable user to create a password that will pass the policy. 

Ideally a password policy should include the following specifications:
- 8 characters or more
- at least one upper case letters
- at least one lower case letter
- at least one special character
- at least one numeral

Each group can have a unique password policy, in the `passwordPolicy` and `passwordRecipe` variables
of its `app-config.json`. A new group takes them from its **content set's** `app-config.defaults.json`
-- group creation does **not** copy `T_PASSWORD_POLICY` into a group. Because the shipped content
sets ask only for 8 characters with an upper, a lower and a digit while `config.sh` ships a policy
that also demands a special character, a stock deployment has two different rules from day one.

Edit a group's policy in the editor at **Configure -> Password Policy for Device Accounts**.
The page asks for settings, not a regular expression:

- **Minimum length** -- a whole number, 8 or more.
- **Require an uppercase and a lowercase letter** -- yes or no.
- **Require a number** -- yes or no.
- **Require a special character such as ! or #** -- yes or no.
- **Password Policy Description** -- the sentence tablets show. It is filled in from the settings;
  you can reword it.
- **Account recovery question** -- the question a teacher answers when registering on the tablet,
  saved as `securityQuestionText` in `app-config.json`. Empty means the default, "What is your year
  of birth?".

### The account recovery question

When a teacher registers on a tablet, the app asks this question and keeps the answer on that tablet
(hashed, never in plain text). If the teacher forgets the password, **Reset password** on the login
screen asks the same question; the right answer and a new password that meets the policy let the
teacher in again.

- The reset works only on the tablet where the teacher registered. A teacher who signed in to an
  existing account on another tablet has no answer stored there and needs an administrator.
- The reset changes the password on that tablet only; it is not sent to the server account.
- Changing the question later does not change the answers already given. Ask something that does
  not change over time and that the teacher will remember.

<img src="../../assets/password-policy.png" alt="Password Policy for Device Accounts: minimum length, the three rules and the description" width="700">

Saving writes the settings into `passwordPolicy` as a regular expression, so tablets that are not
updated yet keep working. The defaults (8 characters, upper and lower case, a number) write exactly
the shipped default rule. A group whose rule was written by hand as a regular expression shows that
expression on the page; saving replaces it with the settings.

The server refuses to save an `app-config.json` whose `passwordPolicy` is not a valid regular
expression (`400 password_policy_invalid`), so every rule that reaches a tablet compiles. A rule
that is already broken -- in a group or in `T_PASSWORD_POLICY` -- is checked as the shipped default
rule on the server and on tablets, and tablets are sent the default rule and its description.

## Which policy applies

For a **device account** (a tablet login belonging to one group), the server resolves in this order:

1. that group's `passwordPolicy`, if it has one;
2. `T_PASSWORD_POLICY`;
3. the shipped default, `(?=.*\d)(?=.*[a-z])(?=.*[A-Z]).{8,}`.

For a **web user** -- an editor or server login, which belongs to no single group -- only
`T_PASSWORD_POLICY` and the shipped default apply.

The group comes first because its policy is the only one its tablets ever showed the user. A server
judging by a different string refuses passwords its own app issued; that is a real defect that
stranded a user on one tablet.

## Groups with no rule, and "No password" groups

- **No rule** (`passwordPolicy` missing from `app-config.json`): the server rule applies. After an upgrade
  from v3.32, a user whose password is weaker is asked for a new one at the next sign-in. Give the group
  its own rule on this page, or save the server rule in every such group with
  `node /tangerine/server/src/scripts/set-group-password-policy.js --write` (without `--write` it only
  lists them). Release the group afterwards.
- **"No password"** can no longer be chosen. A group already on it keeps signing in without passwords.
  Its users cannot sign in on a second tablet until they have a server account with a password.

## Password prompts and accounts

- Tablets ask for the password once a day: the first time the app is opened or brought back on a new day, never while a form is open.
- In the editor, **Add New User** applies the username rule and the password policy as you type.
- An administrator can lock or block a single user. A locked user cannot sync, upload or sign in on the tablet, online or offline; the account and records stay, and the user signs in again once unlocked. A blocked user is logged out and the account and records are removed from the tablet, unsynced ones included. Nothing is removed while media uploads are still pending.

## Tips

If the server's shell has problems interpreting any of the special characters when loading T_PASSWORD_POLICY from config.sh, you may need to add an escape `\` before the special character.

The site https://www.regextester.com/ has been very helpful in testing out password policies. 

