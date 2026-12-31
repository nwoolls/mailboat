# The paid option

The requirements for the paid option, agreed with the owner on
2026-12-15, and the reasons behind them. The work is tracked in
`docs/ROADMAP.md` → Milestone 18 and ships in 1.0.0. The plan it carries
out is Plan 3, Stage B, in `docs/RELEASE.md`; where this file and that plan
differ, this file is newer.

## The paid option in short

Mailboat stays free. Anyone who creates, secures and maintains their own
Google Cloud project can use the whole app at no cost, as today, with the
same drawbacks: Google signs their accounts out every 7 days, because a
project they make themselves stays in Testing.

The paid option is a subscription that signs in with Mailboat's own
Google Cloud project, which Google has verified. It buys no setup and no
weekly sign-out. It adds no features: everything else is the same app.

Nothing about it may read as pushing people to pay, least of all the
people already using the free route.

## Requirements

### A build without the paid client

- While a build carries no paid client (`auth::paid::available()` is
  false), the app looks and works exactly as it did before the paid
  option: no route choice at first start, no paid section in Settings,
  no license checks or other requests to Freemius, and no new text. This
  covers copies built from the public code, CI, and every beta or
  release made while the paid secrets for its channel aren't set, so
  betas and releases can ship during the paid work without changing for
  anyone. A local build with the secrets set is how the paid route is
  tried before then (owner, 2026-12-15).
- Demo mode is the one exception: in any build, its Freemius is a stand-in
  that asks no one, so the paid screens can be pictured and recorded. With
  `MAILBOAT_DEMO_PAID=first-run`, the demo starts as a first launch, where
  the route and key screens are. Keeping the demo out of builds without
  the paid client would only complicate the code (owner, 2026-12-16).
- Every paid screen can be reached two ways: in the demo, and in a local
  build with the paid client against Freemius's sandbox. Each pull request that
  adds a screen says how to see it, and `docs/DEVELOPMENT.md` keeps the
  steps (owner, 2026-12-16).

### Choosing a route

- On first start, the app asks which route to use, on one very simple
  screen that says what each involves:
  - Free: you create, secure and maintain your own Google Cloud project,
    and Google signs your accounts out every 7 days.
  - Paid: sign in with Google, no setup, for a subscription.
- The screen is for new installs. People already on the free route are
  not stopped by it after an update; they hear about the paid option in
  What's new (see "What's new" below) and find it in Settings.
  *(Built 2026-12-19: when Google signs an account out on the free route,
  the "Google signed you out" notice also says that Google ends sign-ins
  on your own credentials every 7 days and that the paid route stays
  signed in. Its "Compare the two" link opens Settings → Subscription.
  "Don't show this again" turns the tip off for good; the notice stays.)*
- The route can be changed at any time from inside the app, both ways:
  free to paid, and paid (canceled or not) back to free.
- One route per app: every account uses the free route or every account
  uses the paid one. Mixing them would let one app hold both, but the
  cases for it are narrow and it is harder to explain.
- *(Built 2026-12-16: the route screen, the key screen and "You're all
  set", from the mockups the owner approved. A new account takes the route
  the app is on: the paid one once any account uses it. An account signing
  in again keeps its own client. Since 2026-12-24 the top of
  each card says what the route costs. The price is set on Polar, and a
  release whose store is set up (`docs/DEVELOPMENT.md`) is built with the
  one it finds there; it isn't written in this repository. A build without a price says "Free for 14 days, then a
  subscription".)*

### Switching clients

- Moving between the two OAuth clients is smooth. It builds on 0.6.0,
  where an account whose sign-in belongs to another client is asked to
  sign in again rather than failing.
- When someone switches route, the app revokes the old client's tokens
  with Google, so the person's Google account no longer lists the old
  client as having access. This is a request to Google, a host the app
  already uses.
- As built: Settings → Subscription is listed on both routes. On the
  free route it shows the first launch's two cards (side by side when
  they fit, one under the other when they don't). On the paid route it
  has Switch… for the user's own credentials. A dialog says what
  changes, then asks for what the new route needs that isn't here yet (a
  license key, or the Google Cloud setup), then signs each account in on
  the new route. Canceling before that last step leaves the route as it
  was. A key accepted or a credentials file saved on the way is kept,
  and the dialog can't be closed while Freemius is checking a key.
- The route changes for every account at once, as that last step starts
  (`route_switch`). An account not signed in on the new route yet keeps
  its mail, doesn't sync, and shows "Sign in to finish switching". When
  it signs in, the old client's refresh token is revoked (best effort, as
  when an account is removed).
- Leaving the paid route takes this computer off the license first. An
  outage at Freemius doesn't stop the switch: the app gives the place back
  later (see "Places on a license" below; before 2026-12-30 the switch
  stopped with an error). If the app stops
  after the license is left but before the accounts move, they stay on the
  paid route without a license, and switching again finishes the move. The
  subscription itself carries on until it's canceled on Freemius.

### The license

- Freemius sells the subscription, monthly or yearly, with a discount for
  yearly. Freemius is the merchant of record, so it handles sales tax. The
  owner has decided the price (2026-12-25), which is not written in this
  repository. One plan covers everything.
- A license covers up to 3 devices. Settings shows the license, a "Remove
  this Mac" ("this computer" elsewhere) button that frees a slot, and a
  link to Freemius's customer portal, which shows the plan and manages the
  subscription. *(Built 2026-12-17 as Settings →
  Subscription, which on the paid route shows the license's state, its
  key, a key to enter when it's ending or ended, Polar's customer portal,
  and "Remove this Mac" (or "this computer"), which needed Polar to answer
  (it no longer waits for the store, since 2026-12-30).
  Also the email address the license was bought with, and how many
  computers it covers, from Polar's answer. The plan's name, price and
  renewal date aren't in that answer, and reading them needs a server of
  ours, so Polar's portal shows them; see the decisions table in
  `docs/ARCHITECTURE.md`.)*
- Any number of Google accounts on a licensed device. A cap couldn't be
  enforced without a server, and Google's quota is per user anyway.
- The license key is kept in the keychain, like Google's tokens.
- The app checks the license with Freemius's public license API (no server of
  ours) about once a day. When it can't reach Freemius, it keeps working on
  the paid client for 7 days from the last successful check. *(Built
  2026-12-16 in `mail_core::license`. The 7 days run from Polar's last
  yes, whatever came after it, so an ended subscription takes the same
  path as a week offline. A clock set back doesn't stretch
  them: the app keeps the latest time it has seen.)*
- A 14-day free trial, with no card asked for. A trial's key ends when the
  trial does. The app then stops accepting it, as with an expired
  subscription.
- Free licenses for the owner, friends and testers are 100% discount codes
  on the normal checkout ("forever" for a subscription), so they get the
  same kind of key as everyone else and the app needs no special path. In
  Polar's sandbox (2026-12-16), a 100% "forever" code on the monthly plan
  issued a license key at checkout, during the trial and with no card asked
  for, and the app's license code activated and checked it. On Freemius
  (2026-12-31), a 100% code that also covers renewals asked for no card and
  gave a license with no end date. In the real store, each person gets a code
  of their own that works once (owner, 2026-12-25), which Freemius's
  redemption limit does.

### When a subscription ends

- An ended subscription (canceled on Freemius's site, a failed payment, or a
  trial that ran out) takes the same path once the 7 days are over: the app
  stops using the paid client for every account. What Freemius says in each
  case is under Moving to Freemius.
- Mail already downloaded stays readable and searchable. Syncing and
  sending through Gmail pause; an account set to send through its own mail
  server (SMTP) still sends that way, since that doesn't use the paid
  client, except a forward whose attachment must first be fetched from
  Gmail (owner, 2026-12-16). A calm banner says what happened and offers "Renew" or
  "Use your own Google Cloud project". Nothing is deleted.
- The paid client's refresh token still works with Google after a
  subscription ends, so the app itself has to stop using it.
- *(Built 2026-12-17: once the accounts are on the paid route and the
  license no longer lets them sync, a banner above the mail says why sync
  stopped ("Your subscription has ended", "Can’t confirm your subscription"
  after 7 days without Polar's answer, or "No license on this computer") and
  that the mail stays. It offers Renew on Polar, Enter a key (Settings →
  Subscription with its field open) and Use your own Google Cloud project
  (the switch). It can't be dismissed. The accounts read "Sync paused" with
  a gray dot instead of showing an error. Seen in the demo with `MAILBOAT_DEMO_PAID=ended`.)*
- *(Changed 2026-12-26: when the banner says "No license on this computer",
  Enter a key comes first and Open Polar replaces Renew on Polar. Someone
  may have only removed this computer, so the subscription may still be
  active.)*
- *(Built 2026-12-24: when someone comes back to the app and Polar's last
  answer wasn't a yes, the app asks Polar again, at most once a minute. If
  it had opened one of Polar's pages in the last hour, it asks again up to
  three more times over the next two minutes, since Polar may take a moment
  to count a payment. Once Polar says yes, the accounts sync at once and the
  banner goes away.)*
- *(Tried in the sandbox 2026-12-25: for an ended trial, Polar's customer
  portal offered Reactivate subscription until a date 14 days after the
  trial's end. Once that was paid, the same key and the same activation
  worked again within seconds. When that subscription was then canceled with
  immediate effect, the portal had nothing to press, and paying again took a
  new checkout, which gave a new key. What the portal shows after the 14
  days wasn't tried. The app can't tell whether the portal can still
  reactivate a subscription, so the banner keeps Renew on Polar first. Once
  that has opened the portal, a line under the buttons (and in Settings →
  Subscription) offers Subscribe again, which opens the checkout and the key
  field (owner's choice from a mockup, 2026-12-25).)*
- *(Built 2026-12-31, with Freemius: Renew asks Freemius about the license
  first. If the license has reached its end, Renew opens the checkout for that
  license, without the trial. Once that is paid, the same key and activation
  work again (seen in the sandbox the same day). If Freemius says the license
  is good, nothing opens and sync goes on. In every other case it opens the
  portal, and only then offers Subscribe again: Freemius gives the same "no"
  for a computer that was removed in the portal, whose subscription may still
  be running, and paying again would charge twice. The link has the license
  key in it, since Freemius takes it that way, so the key ends up in the
  browser's history.)*
- *(Built 2026-12-31: the app's checkout links carry `cart=false`, which turns
  off Freemius's emails to people who leave the checkout unfinished. The
  dashboard has no switch for them. The website's links will need it too. Not
  tried yet: Freemius shows no checkout, not even a test one, until it has
  verified the account.)*
- One free trial per customer: the real store has to refuse a second one
  (owner, 2026-12-25). Freemius doesn't: in its sandbox (2026-12-31), the same
  email address got another trial, with a card and without one. Its docs and
  dashboard show no setting for this that works for apps. We have asked
  Freemius, and what to do if there is none is still to be decided. *(Tried the
  same day in Polar's sandbox, which has a **prevent trial abuse** setting.
  With the setting off, a new checkout with the same email address gave
  another free trial. With it on, the checkout still offered the trial until
  Start trial was pressed, and then asked that customer to pay. It refuses
  an address that already has a running trial or subscription.)*
  *(2026-12-26: in the sandbox, an address that differed only in the part
  after a "+" seemed to count as the same customer.)*

### Support

- *(Owner, 2026-12-31; built the same day.)* People with a subscription can
  email us about anything, a request included, without a GitHub account. The
  Mac's Help menu and ⌘K have "Email us", which starts a new message to the
  support address with the app's version and the system filled in, for the
  person to see and delete.
- Everyone has "Give feedback on GitHub" there, for problems and requests.
- "Email us" is there only while the license works, since sending is paused
  once a subscription has ended. Settings → Subscription shows the address at
  all times on the paid route, and on the free route while there's a license
  on the computer.
- The app gives no reply time.

### Privacy

- The free route makes no network request it doesn't make today. Freemius is
  contacted only after someone chooses the paid route (to start a trial,
  check out, or check a key). A policy pin (`BEHAVIORS` in
  `scripts/policy.ts`) is still to be added for this.
- The app has no analytics. Freemius's dashboard is the only view of trials
  and subscriptions, and that is enough.
- For the paid route, the privacy policy and Settings → Privacy name
  Freemius and what it receives: the license key, the product's ID, the
  number Freemius gave this computer and the random ID the app made for it,
  the app's name and version, and a label that says only the kind of
  computer ("Mac", "Windows PC", "Linux computer"), which Freemius's
  customer portal shows when someone removes a device. No identifier of the
  computer or personal detail is sent (owner, 2026-12-16). The app keeps, on
  the computer only, the number and random ID above, and, for Settings →
  Subscription (owner, 2026-12-17), the key's last four characters and how
  many computers it covers; the policy and Settings → Privacy say so too.
  *(2026-12-24: Settings → Privacy says it, only while the app is on the
  paid route or has a license. The policy follows in 1.0.0's release docs.
  The content security policy doesn't name Polar: the window never contacts
  it, only the Rust side does.)*

### The paid client's credentials

- The client's ID and secret go into official builds only, added while
  building, and never into the public code or a file someone could read.
  They are never stored where the free route keeps its credentials file.
- They are made as hard to pull out of the binary as is reasonable
  (obfuscated, not stored as one plain string). This needs a careful
  design of its own, recorded in the decisions table in
  `docs/ARCHITECTURE.md`. *(Decided 2026-12-15: `crates/core/build.rs`
  scrambles both with a key made for each build, from the client's JSON
  in the release environment's secrets: the stable client's for a pushed
  stable tag, the beta client's otherwise (`scripts/paid-client.sh`).
  `auth::paid` unscrambles them only when needed, and a config's own copy
  of the secret is wiped when the config is dropped; the OAuth library's
  copies are not.)*
- The paid route's sign-in and token requests trust only a built-in list of
  certificate authorities, not the operating system's, so a proxy
  certificate someone adds to their own computer can't read the secret on
  its way to Google. On a company network that inspects TLS, paid sign-in
  fails (owner, 2026-12-15). *(Done 2026-12-15: Mozilla's list of
  authorities, bundled through `webpki-root-certs`, for the
  token requests that carry the secret: the sign-in's code exchange and
  each refresh.)* *(2026-12-19: on such a network the paid route says so,
  and asks for another network, instead of retrying as if offline. Polar's
  requests, on the same connection, say so too.)*
- The official app uses the paid client only while it holds a valid
  license.
- The license check also covers the paid client's credentials copied into
  the free route: someone who pulls the ID and secret out of a build and
  puts them in the credentials file or the environment variables is not on
  the free route. The official app compares the client ID it is given
  there with the paid client's Google Cloud project (the number a client
  ID starts with), so it covers the stable and the beta client alike,
  refuses it when setting up the free route
  with a message that it belongs to the paid option, and treats an account
  already signed in that way as paid, so it needs a license like any other
  (owner, 2026-12-15). A copy built from the public code can leave this
  check out, but it then carries the copied secret itself, which rotation
  makes stop working.
- Beta builds carry a beta client of their own: a second OAuth client in
  the same verified Google Cloud project, so it shares the approved consent
  screen. Its secret can be rotated as often as wanted, up to every beta,
  with no schedule; being able to do that is why betas have a separate
  client.
  Rotating it signs no one out, and turning an old secret off stops the
  betas that carry it from signing in on the paid route. The stable
  client goes only into stable releases, so its secret is first public in
  1.0.0. Until the paid route is complete, neither secret is set, so betas
  offer only the free route, and the owner tries the paid route in local
  builds (owner, 2026-12-15; this replaces "betas carry the paid client").
- A copy built from the public code has no paid client and offers only the
  free route, cleanly.

### Rotating the secret

- The stable client's secret is rotated every 6 months, and at once if it
  leaks. The beta client's secret is rotated whenever wanted (see above).
- Google lets a client hold a second secret while the first still works,
  and refresh tokens belong to the client ID, not the secret. So a
  rotation is: add a new secret, ship a release that carries it, wait 30
  days, then disable the old one (disable first; delete later). Paying
  users on a current build are never signed out.
- The stable client's ID itself is never replaced, because that would sign
  every paying user out.
- A build whose secret was disabled gets `invalid_client` from Google. The
  app shows its own message for this instead of a generic sign-in error
  (built 2026-12-19). A notice at the top right says an update is required
  to keep signing in, looks for it at once (or when asked, if automatic
  checks are off) and offers Install and restart. It has no Later. It also
  shows during setup, when the first sign-in is what Google refuses.
- Such a build can't save a draft or send through Gmail either. A message
  being written is kept in the encrypted cache on the computer instead, so
  Install can go ahead. The updated app opens it again and saves it to
  Gmail, then deletes the kept copy. *(Notice and kept messages built
  2026-12-24.)*

### The website and legal

- The website keeps today's message: Mailboat is free if you set up your
  own Google Cloud project, with the same drawbacks as always. The paid
  option sits beside it as a way to skip the setup, not as the headline.
- Before anyone pays, the website's terms get this text (owner,
  2026-12-25). It replaces the separate refund policy and the promises about
  closing the paid option that were planned:

  > **Subscriptions.** Freemius sells the subscription and handles payment, tax,
  > cancellations and refunds under Freemius's own terms. You can cancel at any
  > time, and your subscription stays active until the end of the period you
  > paid for. Payments aren't refundable, except where the law or Freemius's
  > terms say otherwise. We may change or end the paid option at any time.

- Editing the privacy policy and terms at the same addresses needs no new
  Google verification; changing the consent screen's links, name, logo or
  home page, or adding a permission, does.

#### The price on the website

The pricing section (`#pricing` in `website/index.html`) must show the price
when it goes live. The page in the repository says "Free trial then a
subscription" instead, because the price is kept only on Freemius and never
written here. So the price is pulled from Freemius each time the site is
published, as it is for the app's builds. This isn't built yet. Build it in
the pricing section's own pull request, since merging that publishes the site:

1. Give `scripts/paid-client.sh` a command that prints the two prices. Its
   `paid_store_prices` already reads them from the checkout page, and stops if
   it can't find exactly one monthly and one yearly price in US dollars.
2. In `.github/workflows/website.yml`, add a step before Deploy that puts them
   in the runner's copy of `website/index.html`: the monthly and yearly price
   replace what's inside the Subscribe card's `<p class="cost">`. Nothing is
   committed. If a price can't be read, or its place in the page isn't
   found, the step fails, and the site stays as it was.
3. In the same step, link "Start the free trial in the app" to the checkout as
   well ("or start it here"). Add `&cart=false` to the link only:
   `paid_store_prices` refuses a `PAID_STORE_CHECKOUT` that has it.
4. Set `PAID_STORE_PRODUCT` and `PAID_STORE_CHECKOUT` as variables of the
   `website` environment on GitHub, with the same values as the release's. The release's variables are in an
   environment that this workflow can't read. Freemius has to have verified
   the account first: until then its checkout page shows no price.

After each publish, compare the price on getmailboat.app with the checkout
page. After a price change on Freemius, run the Website workflow by hand on
`main`; until then the site shows the old price. The app shows a new price
only from its next release.

### Moving to Freemius

Freemius replaced Polar as the store on 2026-12-30 (owner). Polar was built
and tried first, and notes in this file dated before then tell what Polar
did.

What differs in the app:

- A computer is an "install" with Freemius: a number Freemius gives, and a
  random ID the app makes for each activation. The random ID isn't taken
  from the computer.
- Freemius gives the license's end date, and its docs leave it to the app to
  check whether that date has passed. The app compares it with the time on
  Freemius's answer, and uses the computer's clock only when it can't read a
  time there.
- The key comes by email. The page after the checkout doesn't show it.
- Freemius's answer doesn't carry the buyer's email address, so Settings →
  Subscription has no "Licensed to".
- The sandbox uses the same address and product as the real store. Only the
  checkout link differs.

Tried in the sandbox on 2026-12-30, with a trial's key and a paid one: a
trial starts with no card; activating, checking and removing a computer need
no secret; a fourth computer is refused, and removing one frees its place; a
wrong key and a removed computer get a clear no. When every place is taken,
activating a computer already counted is refused too, so the app keeps its
activation and checks it instead. With places left, activating again takes
another one, even with the same random ID. With the install's number as well,
the answer is the same install, but Freemius still counts a second place, and
freeing the install frees only one of them. The app never sends that.

#### Places on a license

Freemius counts a computer as soon as it's activated, and only the number in
its answer can check or free that place. So the app keeps a list of its places
in the keychain, each with its key, and adds one before it asks whether the
license is good (owner, 2026-12-30, after asking two independent agents).

- The license in the database names the place in use. A place becomes the
  license only after Freemius says yes to it, so a try that fails never
  touches a license that works.
- The other places are to be given back. The app tries right away, when it
  starts, and every hour while any is left. In the background it only gives
  places back; it never turns one into a license.
- Before a new place is taken with a key, the unused ones with that key are
  given back. If Freemius doesn't answer, no new one is taken.
- "Remove this Mac" and the switch to the free route don't wait for Freemius.

What remains:

- If Freemius's answer to an activation is lost, or the app stops or can't
  save it, a place is taken that the app can't find. Delete all data without
  a connection, or never opening the app again, can also leave one taken.
  Customers can free it in Freemius's portal (seen in the sandbox,
  2026-12-31), but the portal shows each computer only by its kind ("Mac"), a
  number and a date. Someone with several of a kind may not know which one to
  remove. Deactivating the license there frees every place, and each
  computer then has to enter the key again.
- While Freemius can't be reached, someone new can't start on the paid route.
  They can try again later or use the free one.

Tried in the sandbox on 2026-12-31. The app reads each of these answers
correctly:

| What happened | What the key does |
|---|---|
| A trial or a paid period reached its end | Freemius still answers, with an end date in the past. A new computer is refused (`license_expired`) |
| The subscription was canceled | The key works until the end of the period already paid for |
| The license itself was canceled, or the computer was removed | A clear no, the same one for both (`invalid_license_key`) |
| A payment was refunded | Nothing changes, unless the refund is made with the choice to expire or cancel the license |
| Someone paid again through a link with their key in it (`license_key=`) | The same key and the same activation work again, after a trial and after a paid period |
| A 100% code was used | The license has no end date (`expiration` is `null`) |

What the customer portal offers:

- Canceling a subscription, and freeing one computer or all of them.
- Renew, after a subscription was canceled. It opens a checkout for the same
  license.
- No way to pay during a trial. After a trial there is no Renew either, only
  an "Upgrade to" menu behind an arrow on the Licenses page. This is why the
  app's own Renew opens the checkout for the license.

Still open:

- **A failed renewal.** The sandbox can't force one. Freemius's docs say that
  it tries again 1 day later, then 3 days after that, then 5 days after that.
  If the last try fails, it cancels the subscription and the license. It
  emails the customer after each failure, with a link to the checkout. The
  app would then get the same no as for a removed computer, so Renew would
  open the portal first.
- **A second trial** for the same customer (see When a subscription ends).
- **The checkout links with `cart=false` and `license_key=` that the app now
  makes.** The sandbox's checkout worked for the tries above, but later the
  same day Freemius stopped showing any checkout until it has verified the
  account. Verification has been asked for.

#### The store's dashboard

Set up on 2026-12-31. Prices and plans are the owner's to change, and the
secret key stays on its page in the dashboard: the app never needs it.

- The store and the product link to the website, and the product to its
  terms. The terms need their subscription text before anyone pays (see The
  website and legal).
- All of the store's emails give the support address as the sender. They
  come from Freemius's own mail server.
- The checkout calls each place a "Device" and shows the app's icon.
- The emails after a trial, a subscription and a free license starts have a
  "How to start" section: install the app, then paste the key when it asks
  for one, or in Settings → Subscription.
- Emails asking for a review are off. Emails about an unfinished checkout
  can't be turned off there, so the app's checkout links have `cart=false`,
  and the website's will need it too.
- Not used: the affiliate program, webhooks, and sending from our own domain.

Fields save when you leave them, except on the product's Information page,
which has an Update button. Asking for verification pauses live sales until
it's approved. Tell Freemius before anything we answered on the verification
form changes, such as the AI providers the app offers.

### Changing the store

The app takes the store's name from one place, so that a store can be replaced
if it can't be used (owner, 2026-12-28). One store is built in at a time.
`mail_core::license::store` says what the app needs from it, and
`mail_core::license::freemius` is Freemius's version: its requests, its name,
what its keys look like, and the settings a build is given. The screens take
the name from there (`STORE_NAME`).

A store has to offer license checks that need no secret (there is no server
to keep one on), an activation for each computer, an answer that tells "no"
apart from an outage, and a customer portal.

To move to another store, write its module and name it in `store.rs`, then
change what is still Freemius's:

- the price lookup in `scripts/paid-client.sh`, and the `PAID_STORE_…` steps in
  `docs/DEVELOPMENT.md`
- screen text that depends on the store: where the license key is shown, the
  trial without a card, prices in US dollars, renewing in the portal, and
  what the store receives (Settings → Privacy)
- how soon the app asks again when someone comes back from paying
- the keychain entry: if the new module uses another, deleting the app's
  data must still delete the old one, once a release has used it (`forget`
  in `license/mod.rs`)
- the tests that answer as Freemius does, and the ones that expect its name
- this file, and the website's terms and privacy policy once they name the
  store

A license is saved with the API address and seller ID it was activated with,
and a build with a different address or seller ID ignores it and doesn't send
its key. The store's name isn't saved, so the new store must differ from the
old one in one of the two.

### What's new

- The in-app What's new (moved from "Later / unscheduled" into 1.0.0) is
  how existing users learn about the paid option: a page for the version
  they updated to, not a prompt to subscribe.

### The version

- The release that ships the paid option is 1.0.0: one `major` changeset,
  betas as `1.0.0-beta.N`.

## Decisions and why

| Decision | Chosen | Not chosen, and why |
|---|---|---|
| Where the secret lives | In the official app, obfuscated, used only with a valid license; rotation as the backstop | A server of ours doing the token exchange: every paid user's refresh token would pass through it, which breaks "only Google and your computer", likely changes the CASA assessment, and adds a service that must stay up |
| Which client betas carry | A beta client in the same verified project, its secret rotated whenever wanted, up to every beta | The stable client: its secret would be public from the first paid beta, and rotating it per beta would mean rotating the stable secret, which paying users depend on, with every beta |
| Offline grace | 7 days from the last yes | 30 days (a lapsed or shared key works for a month); paid-through date only (strict, needs a check near renewal) |
| When a subscription ends | Pause sync and sending, keep mail, offer Renew or own credentials | Sign accounts out: cleaner, but the cache feels lost until they choose |
| Rotation overlap | 30 days | 7 days (more slow updaters hit the message); 90 days (a leaked secret works for a season) |
| Rotation schedule | Every 6 months | Every 3 months (a rotation every other release); yearly with CASA (copies last longer) |
| Old tokens on a switch | Revoke with Google | Forget locally only: the old client stays listed in the person's Google account |
| Trial | 14 days, no card | A card up front converts by habit, which is the pushy pattern to avoid |
| Devices per license | 3 | 2: tighter against sharing, more "out of activations" emails |
| Free licenses | 100% discount codes | Keys granted by hand: depends on Freemius allowing it, and a second path |
| An activation Freemius didn't confirm | A list of places in the keychain, apart from the license | Saved as the license, waiting for its first yes: one license can't hold a working one and a new try. In memory only: quitting loses the place. 7 days' access at once: someone could finish setting up on a key that turns out to have ended |
| Accounts per app | All on one route | Mixed: flexible, but narrow uses and harder to explain |
| Version | 1.0.0 | Another 0.x minor: taking money is when people expect stability |

## Open questions

- How to keep to one free trial per customer, since Freemius doesn't (see
  When a subscription ends).
- What's new's own open questions (its roadmap item lists them).

## Sources

- Google, [Setting up OAuth 2.0](https://support.google.com/cloud/answer/6158849):
  client secret rotation.
- Freemius, [Integrating license key activation](https://freemius.com/help/documentation/saas/integrating-license-key-activation/):
  activating, checking and removing a computer without a secret.
- Freemius, [Testing](https://freemius.com/help/documentation/checkout/integration/testing/):
  the sandbox and its test cards.
