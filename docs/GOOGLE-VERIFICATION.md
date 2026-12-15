# Google verification

What Google asks for when the app moves from Testing to production, and the
answers, written from what the code does (`crates/core/src/auth/oauth.rs`
for the permissions, the modules named below for how each is used). Keep it
true: when a permission or its use changes, change this page, the privacy
policy (`website/privacy.html`) and the demo video together.

The submission is made from a Google Cloud project that belongs to the
project, not to a person, in its own organization. The app's name, logo,
home page, privacy policy and terms are on the Branding page, and the
domain is verified in Google Search Console.

## Order

1. The site is live (home page, privacy policy, terms).
2. Publish the app to production (Google Auth Platform → Audience). From then
   on people see "Google hasn't verified this app" until verification
   finishes, and the app is capped at 100 users.
3. Verify the branding and publish it (Google Auth Platform → Branding →
   Verify branding, then Publish branding). The data-access step of the
   Verification Center stays locked until this is done, and a verified result
   that isn't published within 7 days expires.
4. Fill in the Verification Center: a reason for each permission (below), the
   demo video, and the contact details.
5. Submit, then answer Google's questions by email. Restricted permissions
   (Gmail) can take weeks.
6. The security assessment (CASA). Google's rule asks for one when an app can
   reach restricted data from or through a third-party server. This app has no
   server of the project's, and the submission asked to be exempt. Google
   didn't grant it (2026-11-15): it requires an ADA CASA assessment at level
   AL1 by 2027-02-12 from an ADA-authorized lab, then every year. The work is
   in `docs/ROADMAP.md` → 0.3.0 → Security assessment (CASA); reply to
   Google's email once it is done.
7. Google approves the permissions (2026-12-13), then a new assessment every
   year (`docs/CASA.md`). A new permission, or a change to the consent
   screen, needs a new verification request.

## The eight permissions

Mailboat is an email app that runs on the user's computer. It has no server:
mail goes from Google to the computer and is kept there. These are the
reasons, ready to paste.

**`https://www.googleapis.com/auth/gmail.modify`** (restricted)
Mailboat is an email client. It reads the user's mail to show it (messages,
conversations, labels and the history that keeps the local copy current),
changes it when the user asks (archive, move to Trash, star, mark read or
unread, label), saves drafts, and sends the messages the user writes. No
narrower permission does this: read-only access can't archive or label,
and the send and compose permissions can't read. Mail is downloaded to the
user's own computer and kept in a local database; it is not sent to any
server of ours.

**`https://www.googleapis.com/auth/gmail.settings.basic`** (restricted)
Lets the user edit three things that live in Gmail's settings from inside the
app: filters (rules), the signature for each address they send from, and the
vacation reply. Because Google stores them, filters and the vacation reply
keep working when the app is closed. The app reads three things: the
account's "Send mail as" addresses and their signatures while it syncs (at
start-up and sign-in), so the composer can offer them; the vacation reply's
state, so the main window can show that it is on; and the filters, when the
user opens Settings → Rules. It writes only when the user saves a change in
Settings → Rules, Signatures or Vacation responder.

**`https://www.googleapis.com/auth/calendar.events.owned`** (sensitive)
Answers meeting invitations in the email, as Gmail does. It covers events on
calendars the user owns only, and the app uses only the primary calendar.
Since 2026-11-09 the app asks for this instead of the broader
`calendar.events`, which accounts that signed in earlier may still hold; the
app accepts either, so those accounts don't have to sign in again. When a message holds
a calendar invitation, the app finds the event on the user's primary
calendar by its iCalendar ID, shows the user's current answer and any events
it clashes with, and sets the answer (Yes, Maybe or No) when the user
chooses. If the invitation isn't on the calendar yet, the app adds that one
event first, then records the answer. It works only on the primary calendar: it adds or answers the event in the
message, and reads nearby events to show clashes. For an invitation that was
canceled and is still on the calendar, it removes that event when the user
presses "Remove from calendar".

**`https://www.googleapis.com/auth/contacts.readonly`** (sensitive)
Suggests addresses while the user writes a message, by matching what they
type against their saved contacts. Read-only. The list stays on the
computer and is never uploaded.

**`https://www.googleapis.com/auth/contacts.other.readonly`** (sensitive)
The same suggestions from "Other contacts", the addresses Google saved
automatically from the user's mail. Read-only, kept on the computer.

**`openid`, `https://www.googleapis.com/auth/userinfo.email`,
`https://www.googleapis.com/auth/userinfo.profile`** (basic)
Identify the account being added: its address and picture, shown for the
account in the app's sidebar and used to keep accounts apart, and its name,
which the app uses as the sender's name when Gmail leaves it blank.

## What happens to the data

- Mail and Google data are stored on the user's computer, not on any server
  of the project's, apart from the transfers listed below that the user turns
  on. Refresh tokens are in the system keychain, never in a file. Removing an
  account deletes its token and its mail cache. Remote images the app
  downloaded stay in a cache the accounts share, until newer ones push them
  out or the user clears it in Settings.
- No Mailboat server, account or analytics. The developer never receives mail
  or Google data.
- The project does not sell it, use it for advertising or use it to train AI
  models, and does not read it except where the user agrees, or for security,
  legal or support reasons that Google's Limited Use rules allow.
- Mail reaches an AI provider only when the user has chosen that provider for
  a feature, in Settings → AI (the conversation's text is sent to write its
  summary when a long conversation is opened while the summary setting is
  Automatic; each conversation that scrolls into view is sent for the list's
  summaries when the user turns those on). Apple
  Intelligence runs on the Mac. The MCP server for AI apps is off for every
  account until the user turns it on, shares neither Spam nor Trash, and
  cannot send mail.
- The use of information from Google APIs adheres to the Google API Services
  User Data Policy, including the Limited Use requirements.

## Demo video

Unlisted on YouTube, in English, recorded on a screen with the browser's
address bar visible. Use a dedicated test Google account with made-up mail
(never anyone's real mailbox), and keep the real account out of the frame.

The script answers the rows of Google's checklist email (2026-11-09): the
consent screen with every permission expanded, each permission's use shown,
and, for every write, the result in the Google account itself. Record it on
the stable 0.2.0, so it shows what the policy describes. About 9 to 11
minutes, with a caption naming the permission in each scene.

0. A title card (about 5 seconds) listing the permissions the app asks for.
1. The website: the home page, the Download buttons (not clicked), then the
   privacy policy, scrolled through with a pause on the list of Google
   permissions, "How your data is stored and protected", "Retention and
   deletion" and the Limited Use statement (the headings of the policy
   update in pull request #92, live once 0.2.0 ships). This is the entry
   point.
2. First launch: the app opens on "Guide me", so press **Change**, then "I
   already have my OAuth credentials", then **Choose file…** and pick the
   client file. "Add your Gmail accounts", "Sign in with Google". At the
   account chooser, expand the address bar so `client_id=` shows. Then the
   "hasn't verified this app" screen, then the consent screen with **every
   permission expanded**, Select all, Continue, and the account syncing.
   Right after onboarding, set Settings → Appearance → Transparency to 0%
   (a clean start resets it), so nothing shows through the window.
3. Gmail, read and change (`gmail.modify`): archive, label, send, save a
   draft, move to Trash. After each, cut to Gmail on the web: All Mail, the
   label, Sent, Drafts, and the trashed message found by searching Trash
   (`in:trash` and its subject), never the whole Trash list.
4. Gmail settings (`gmail.settings.basic`): edit a rule, change the
   signature, turn the vacation reply on and off. Cut to Gmail's Settings:
   Filters, the signature, the vacation responder. Reload Gmail's settings
   page after each change: it doesn't refresh by itself. Gmail can hold
   several named signatures; the app edits the one Gmail uses for new mail
   (its "For new emails use" default), so select that one in the list.
5. Calendar (`calendar.events.owned`): answer an invitation; answer one
   that isn't on the calendar yet, which the app adds first and then
   records the answer. Cut to Google Calendar after each (the card's "Open
   in Calendar" opens the event). A canceled meeting can only be removed
   while it is still on the calendar; Google removes it from a guest's
   calendar when the organizer cancels, so the app shows it as Canceled with
   no button. Leave that part out unless it is set up and tried first.
6. Contacts (`contacts.readonly`, `contacts.other.readonly`): write a
   message and type a name from saved contacts, then a name that is only in
   Other contacts. Cut to Google Contacts and its "Other contacts" page,
   showing both people.
7. Basic profile (`openid`, `email`, `profile`): the address and picture in
   the sidebar.
8. Settings → Privacy, and Settings → AI: Apple Intelligence on the Mac by
   default, a cloud provider only if chosen, AI apps off. The warning that a
   provider may train only shows once one is chosen, so choose ChatGPT or
   Claude for one job, let the warning show, and set it back.
9. Settings → Accounts → Remove (the dialog says it asks Google to end the
   sign-in), then "Delete all data". Cut to the demo account's third-party
   access page: the app no longer appears.

Who does what: the agent drives the app, the browser and the recording,
including the Google sign-in clicks and the policy scroll, after checking that
the account on screen is the demo account; it stops and hands over if Google
asks for a password or to confirm it's you. The owner only picks the client
file in the file dialog.

Set up before recording:

- Remove the app's access at `myaccount.google.com/permissions`, so the
  consent list is full. That page lists every app the account ever linked:
  remove any that has nothing to do with Mailboat, or it shows on screen.
- Sign every other account out of the demo browser profile, so the account
  chooser lists the demo account only.
- Seed the demo mailbox: an invitation that isn't on the calendar yet, a
  cancelled invitation, a saved contact, and a contact that appears only
  under Other contacts.
- Windows sized alike (the app, the browser), Do Not Disturb on, a recording
  with a fixed length. Hide the browser whenever the app is in front, and
  bring the browser's sign-in and Calendar pop-ups to the front when they
  open (Arc can open them behind its main window).

Making the captions: make each one a PNG banner (Pillow) and overlay it with `ffmpeg`
(`overlay` with `enable='between(t,a,b)'`), since `ffmpeg` here has no text
filter. Note the time of each scene while recording. The banners are burned
into the video, so reviewers see them whatever their caption setting. Don't
also upload the `.srt` to YouTube as captions: with captions on, YouTube draws
them over the bottom of the picture, on top of the banners. Keep the `.srt`
beside the video in case burned-in captions are ever not enough.

### Captions

Approved by the owner on 2026-11-11. One banner at a time along the bottom
edge; "then" marks the cut to Google's own page. Keep each claim to what the
code does; if the app changes before the take, change the caption with it.

0. Title card: "Mailboat, a desktop email app for Gmail. This video shows each
   Google permission it asks for, and the result in the Google account." It
   also lists the eight permissions.
1. Website:
   - "getmailboat.app: the home page and downloads."
   - "The privacy policy: the Google data the app uses, how it is stored and
     protected, how long it is kept, and the Limited Use statement."
2. First launch and sign-in:
   - "First launch: the app signs in through the Mailboat Google Cloud
     project's OAuth client."
   - "Sign-in happens in the browser. The address shows the client ID
     (client_id=)."
   - "Google's consent screen, with every permission the app asks for."
   - "Signed in. Mail syncs from Gmail to this computer."
3. `gmail.modify`:
   - "gmail.modify: archive a conversation." then "In Gmail: out of the
     Inbox, in All Mail."
   - "gmail.modify: add a label." then "In Gmail: the label is on the
     conversation."
   - "gmail.modify: send a message." then "In Gmail: in Sent."
   - "gmail.modify: save a draft." then "In Gmail: in Drafts."
   - "gmail.modify: move a conversation to Trash." then "In Gmail: in Trash."
4. `gmail.settings.basic`:
   - "gmail.settings.basic: create a rule (a Gmail filter)." then "In Gmail
     settings: the new filter."
   - "gmail.settings.basic: change the signature." then "In Gmail settings:
     the new signature."
   - "gmail.settings.basic: turn the vacation reply on, then off." then "In
     Gmail settings: the vacation reply."
5. `calendar.events.owned`:
   - "calendar.events.owned: answer a meeting invitation, on the person's own
     calendar." then "In Google Calendar: the answer."
   - "An invitation not yet on the calendar: the app adds it, then records the
     answer." then "In Google Calendar: the event, with the answer."
6. Contacts:
   - "contacts.readonly: address suggestions from saved contacts."
   - "contacts.other.readonly: suggestions from Other contacts, the addresses
     Google saved automatically." then "In Google Contacts: the saved contact,
     and Other contacts."
7. Basic profile: "openid, email, profile: the account's address and picture,
   in the sidebar."
8. Privacy and AI:
   - "Settings → Privacy: everything that leaves the computer, and the setting
     behind each."
   - "Settings → AI: Apple Intelligence, on this Mac, by default. Claude or
     ChatGPT only if the person chooses one, with a warning that the provider
     may train on what it receives."
   - "AI apps: off for every account until turned on."
9. Removal:
   - "Remove account: deletes its mail and images on this computer, and asks
     Google to end the sign-in."
   - "Delete all data: removes every account and everything else the app keeps
     on this computer, except the Google client file."
   - then "In the Google Account: the app no longer has access."

### What recording it taught

The first two takes were redone, so this is what to do next time:

- Use a browser profile that is signed in to the demo account only, so the
  account chooser lists nothing else.
- The OAuth client ID is in the address of the account chooser page (it
  contains `client_id=`). Later Google pages use opaque tokens and the
  "hasn't verified this app" page shows none. Click the address bar on the
  chooser page and hold, then press Esc, so the browser's history
  suggestions don't stay on screen.
- Google collapses the permission list ("already has some access") when the
  account granted access before. Remove the app at the account's third-party
  access page (`myaccount.google.com/permissions`) first, so every permission shows with its box.
- Record the screen with a fixed length (`screencapture -v -V <seconds> <file.mov>`)
  and let it end on its own. Stopping it with a signal throws the file away.
  A take is about six minutes. Shrink it to 1080p before uploading, for example
  `ffmpeg -i take.mov -t <seconds> -vf "fps=30,scale=1920:-2" -c:v libx264
  -crf 24 -pix_fmt yuv420p -an out.mp4` (`brew install ffmpeg`); `-t` cuts
  the idle end.
- Settings edits (a rule, a signature, the vacation reply) stay in the demo
  mailbox, so use a new value in each take.
- In the first takes, removing the last account left the app at the "Make it
  yours" onboarding step. That is fixed: it now stays in Settings →
  Accounts with an empty list.
- A dry run on 2026-11-11, on a build with the narrower calendar permission
  and the updated policy and run against a personal Google project, went
  through every scene above except "Delete all data" and the invitation the
  app adds first. Every permission worked and was checked in the Google
  account. The setup notes and scene details above come from it. Gmail on the
  web ignored synthetic clicks; real mouse events worked. Give the app a real
  click before typing after any pause, as focus may have moved elsewhere.
- The take of 2026-11-11, on the released 0.2.0 against the submitted project:
  - YouTube caps uploads at 15 minutes until the channel's phone number is
    verified (youtube.com/verify), and links in the description need a
    further identity check; leave the link out. The take ran about 17
    minutes.
  - Arc's address field is too narrow to show the whole sign-in address.
    Copy it to find where `client_id=` sits, then move the caret there with
    the arrow keys so the ID is in view; the up arrow picks a suggestion
    instead.
  - In production, the "hasn't verified this app" screen hides the way on
    behind Advanced, then "Go to Mailboat (unsafe)".
  - A clean start's transparency starts at 94% (window) and 66% (list); drag
    both sliders to 0%, as the keyboard's Home key scrolls the page instead.
  - For the invitation the app adds first, set the demo account's Google
    Calendar to add invitations only when answered (Settings → Event
    settings), send it, leave it unanswered, and set the option back after
    the take. Answer the other invitation as Maybe on the web first, so the
    app's Yes shows as a change.
  - Choosing Claude or ChatGPT in Settings → AI needs Connect, which signs in
    to that provider; the training warning was left out of the take, and the
    AI page's own text (on this Mac by default, a cloud provider starts as a
    button, AI apps off) carries the scene.
  - The recording started before the first scene and ran on a fixed timer
    (`screencapture -v -V 1200`). Gmail on the web, Calendar, Contacts and
    the linked-apps page were all reached by typing their address into Arc.

## How a reviewer tests Mailboat

Written for Google's "active test credentials" and "clear integration access"
rows. The app is In production, so a reviewer needs no test-user entry: they
sign in with a Google account allowed to grant access to the app (a Workspace
administrator can block third-party apps, and until Google approves the app,
at most 100 accounts can ever grant it these permissions over the project's
lifetime, revoked ones included) and see the "hasn't verified this app" screen
(step 3 has the buttons).
No test login is shared, and the demo account's password stays private.

1. Download 0.2.0 from the website (`getmailboat.app`), install it and open
   it.
2. The app has no Google client of its own, so it needs ours. The owner
   shares it privately, never on GitHub or the website: either the client
   file, or the Client ID and Client secret as text. The app's first-run
   "Google Cloud" step opens on "Guide me": press **Change**, choose "I
   already have my OAuth credentials", then **Choose file…** and pick the
   file (it needn't be named `client_secret_….json`), or "Paste ID and
   secret" and paste the two values.
3. "Add your Gmail accounts", then "Sign in with Google". In the browser
   choose an account. On "Google hasn't verified this app", press Advanced,
   then "Go to Mailboat (unsafe)" (the production form of the warning). Tick
   Select all, Continue. The account syncs in the app.
4. To see each permission at work, with the result in the Google account:
   archive, label, send and draft a message (Gmail); Settings → Rules,
   Signatures, Vacation responder (Gmail settings); answer an invitation
   (Calendar); type a name in a new message (Contacts); Settings → Privacy.
5. Settings → Accounts → Remove ends the sign-in at Google: the app
   disappears from `myaccount.google.com/permissions`.

The steps are written from the real screens: check them against 0.2.0 once it
is out, before they go to Google. The private link, or the reply carrying the
two values, is the owner's to send. After the review, rotate the client
secret (the console's "Add secret", then disable the old one). Google's
guidance on whether a desktop app's client secret is confidential is not
consistent, so check its current documentation.

## Status

Updated as each piece is done.

- [x] Search Console: domain `getmailboat.app` verified (2026-11-07)
- [x] Cloud project, APIs enabled (Gmail, Calendar, People)
- [x] Branding: name, logo, home page, privacy policy, terms, domain, contacts
- [x] Data Access: the eight permissions (both Gmail permissions are restricted)
- [x] Desktop OAuth client created
- [x] The site live at `getmailboat.app`
- [x] Publish to production (2026-11-07)
- [x] Branding verified and published (2026-11-07)
- [x] Demo video recorded and uploaded, unlisted on YouTube (2026-11-07)
- [x] Verification Center filled in and submitted (2026-11-07). Google's
  Trust and Safety team said the first email would come within 3 to 5
  days and the whole review could take 4 to 6 weeks. Until it finishes,
  the consent screen people see is the last approved one and each
  sign-in shows "Google hasn't verified this app". Don't switch the app
  back to Testing or change the user type meanwhile: Google warns that it
  can delay the review, and a logo change after branding is verified needs
  a new review.
- [x] Google's checklist email (2026-11-09), answered on 2026-11-11. Before
  replying: the calendar permission narrowed to `calendar.events.owned` in
  Data Access, with its justification rewritten (Google re-reviewed the
  homepage and branding the same day and they passed again); 0.2.0 released
  with the narrower permission; the privacy policy brought up to date; a
  new demo video, on 0.2.0 against this project, linked in Data Access in
  place of the first. The reply, in the email thread, covered least
  privilege, the video, the policy, the AI safeguards, test access and the
  security assessment. Test access needs the OAuth client, which the verification
  request has no field for while under review, so the reply carries a private,
  expiring link to it, never the values themselves. Rotate the client
  secret after the review.
- [x] Google's answer on a security assessment (exempt, or required and by when):
  required (2026-11-15). An ADA CASA assessment at level AL1 (formerly Tier 2)
  by 2027-02-12, from an ADA-authorized lab, then every year. The work is in
  `docs/ROADMAP.md` → 0.3.0 → Security assessment (CASA), and the work after
  it → CASA assessment, after 0.3.0. How to go through it each year:
  `docs/CASA.md`.
- [x] The security assessment's letter of validation. The self-assessment
  went to the lab on 2026-11-25 (`docs/ROADMAP.md` → CASA assessment, after
  0.3.0). The lab approved it (the assessment passed on 2026-12-09) and sent
  the letter to Google, and the reply to Google's email went out on
  2026-12-09.
- [x] Google's final decision on the permissions: approved (2026-12-13), for
  `gmail.modify`, `gmail.settings.basic`, `contacts.readonly`,
  `contacts.other.readonly` and `calendar.events.owned`. The app must be
  recertified every year (a new assessment, `docs/CASA.md`). A new
  permission, or a change to the consent screen's configuration, needs a new
  verification request, and an approved permission doesn't extend to new ones.
  The approval email names those two cases and no others. The consent screen
  stores a link to the privacy policy, not its text, so changing the policy at
  the same address (for example, when a feature changes what leaves the
  computer) needs no new request. The policy must still match what the app
  does.
- [ ] Rotate the client secret, now that the review is over (the console's
  "Add secret", then disable the old one). Check first what builds that carry
  the old secret do once it is disabled.

Choices made on the submission form: the Gmail permissions were described
as an "Email client"; the questionnaire answers were No to personal use,
internal use, development or testing use and a WordPress plug-in; the extra
details box said there is no server of ours and asked to be treated as
exempt from the assessment. Two boxes were ticked at the end: that the
requirements were read and the app meets them, and that restricted permissions
need an assessment (every year, from an independent assessor) unless Google
agrees otherwise.
