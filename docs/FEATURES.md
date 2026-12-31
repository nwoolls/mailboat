# Features

A look at what Mailboat does, one picture at a time. Every picture is Mailboat's
demo mode: made-up people and mail, nothing real. (The short version is in the
[README](../README.md).)

The bold line under each heading is the short version: a tagline here, and a
ready-made post on its own, one feature at a time or all at once. The features
that move also have a short loop: a small GIF for a page and an MP4 for a post.

There are trailers too, with music. [The main one](https://getmailboat.app/video/trailer.mp4)
(77 seconds) goes through a morning's mail: a reply written with AI, a Todoist
task, the keyboard, unsubscribing, a warning about a suspicious sender, search,
and the sky toy at Inbox Zero.

Three shorter ones, 28 seconds each, cover
[Gmail features](https://getmailboat.app/video/trailer-gmail.mp4), [Inbox Zero](https://getmailboat.app/video/trailer-toybox.mp4)
and [speed](https://getmailboat.app/video/trailer-fast.mp4).

[What's new in 0.7](https://getmailboat.app/video/trailer-release.mp4)
(75 seconds) shows the newest release: Unsubscribe and Subscriptions, To Reply,
emoji reactions, Todoist tasks, calendar events, Move to, Find, importing from
Apple Mail, the warning about a suspicious sender, and contact photos.

## Gmail features that IMAP clients can't do

Mailboat talks to Gmail's own API, so the things that live in your Gmail
settings work from the app, and keep working when it is closed.

▶ [The Gmail features trailer](https://getmailboat.app/video/trailer-gmail.mp4) (28 seconds, with music)

### Rules

**Edit your Gmail rules in the app. They keep working when it's closed.**

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/features/rules-dark.png">
  <img src="images/features/rules-light.png" alt="The rule editor over the list of rules: mail from a sender is starred and labeled Travel, with a count of the conversations that match now" width="800">
</picture>

Your Gmail filters, edited in the app. Match on who sent it, who it is to, the subject, words, size or an attachment, then star it, label it, skip the Inbox, mark it read or mark it important. The editor says how many conversations match now, and can apply the rule to them. Google runs the rules, so they work with Mailboat closed.

### Vacation responder

**Set Gmail's out-of-office reply without opening a browser.**

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/features/vacation-dark.png">
  <img src="images/features/vacation-light.png" alt="The vacation responder set up with first and last day, a subject and a formatted message" width="800">
</picture>

Gmail's automatic reply while you're away: the first and last day, a subject and a formatted message, and whether it goes only to your contacts or your organization. Google sends it, even when Mailboat is closed.

### Signatures

**Gmail keeps a signature for each of your addresses.**

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/features/signatures-dark.png">
  <img src="images/features/signatures-light.png" alt="The signatures page listing a signature for each of two addresses" width="800">
</picture>

A signature for each address you send from, kept in Gmail so it follows you everywhere. New mail and replies get the right one for the From address.

### Label colors

**Set Gmail's label colors from the sidebar.**

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/features/labels-dark.png">
  <img src="images/features/labels-light.png" alt="A label's menu in the sidebar with its Color grid open, over an inbox whose rows show their labels" width="800">
</picture>

A label's menu (the ⋮ on its sidebar row, or a right-click) sets its color from Gmail's own grid, whether it shows in the sidebar always, only with unread mail, or not at all, and whether it shows on conversations. Rows show up to two labels after the subject. The changes are saved in Gmail.

### Move to

**File a conversation under a label in one step.**

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/features/move-to-dark.png">
  <img src="images/features/move-to-light.png" alt="The Move to menu over a conversation: a field to type in, the labels, then Spam and Trash" width="800">
</picture>

Press `v`, or use Move to in the toolbar, and pick a label. It takes the place of the conversation's other labels and the Inbox, as in Gmail. Type to find a label or make a new one. Spam and Trash are in the same menu, and so is the Inbox for a conversation that isn't in it. One Undo puts everything back.

### Meeting invitations

**Reply to a meeting invitation without leaving the email.**

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/features/invitation-dark.png">
  <img src="images/features/invitation-light.png" alt="A meeting invitation in the reader with Yes, Maybe and No buttons, under an AI summary" width="800">
</picture>

Answer Yes, Maybe or No in the email itself. The answer goes through Google Calendar, and the summary above says what the meeting is about.

### Import from Apple Mail

**Bring old mail from Apple Mail into Gmail.**

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/features/import-dark.png">
  <img src="images/features/import-light.png" alt="The import sheet: an Apple Mail export's mailboxes, how many emails each has, and the label each gets in Gmail" width="800">
</picture>

*Animated:* [GIF](images/loops/import.gif) · [MP4](images/loops/import.mp4)

Import Mail… (in the File menu and ⌘K) adds the emails from an Apple Mail export to a Gmail account. You choose which mailboxes to bring, and your folders become Gmail labels, nested or flat. The import keeps going in the background while you use the app, and goes on from where it was if you quit. An email Gmail already has from an import isn't added twice. At the end, a report lists any email that wasn't imported, and why.

## AI that stays optional

Apple Intelligence runs on your Mac and is the default. You can use your own ChatGPT or Claude subscription instead (no API keys). Nothing is sent without you seeing it.

### Write with AI

**Apple Intelligence suggests replies and writes drafts on your Mac.**

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/features/write-with-ai-dark.png">
  <img src="images/features/write-with-ai-light.png" alt="The writing assistant beside a reply, with a draft written from a reply idea and Insert and Replace buttons" width="800">
</picture>

*Animated:* [GIF](images/loops/write-with-ai.gif) · [MP4](images/loops/write-with-ai.mp4)

Say how to reply, or tap a reply idea, and the assistant drafts it from the conversation, a word at a time. Refine it, then Insert or Replace. It reads the conversation you're answering, and nothing is sent until you press Send.

Each account can have its own writing style, in Settings → AI → Writing: a few words such as "Friendly and professional" for work and "Friendly and casual" for personal mail, which the assistant follows when it writes an email from that account.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/features/writing-style-dark.png">
  <img src="images/features/writing-style-light.png" alt="Settings → AI → Writing style, with a box for each account, one set to Friendly and Casual and the other to Friendly, Professional and Brief, and phrases to add under each" width="800">
</picture>

### Summaries

**Read a long thread in a few bullet points.**

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/features/conversation-dark.png">
  <img src="images/features/conversation-light.png" alt="A conversation with a short summary above the messages, marked as written by Apple Intelligence" width="800">
</picture>

A few points above a long conversation, and a one-line summary in place of each row's first words. They are written on your Mac and reused until new mail arrives; they stay saved on your computer until they are written again or cleared, or forgotten at quit if you turn off Keep saved summaries in Settings → AI.

### AI apps (MCP)

**Let Claude search, label and archive your Gmail and save drafts for you to send.**

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/features/ai-apps-dark.png">
  <img src="images/features/ai-apps-light.png" alt="Settings, AI: the writing provider, and the AI apps section with the first account's switches for reading mail, creating drafts, labeling and archiving" width="800">
</picture>

Let Claude Desktop, Claude Code or another MCP app search and read your mail through Mailboat, while Mailboat is open, and save drafts. They can also put your labels on a conversation, and archive it. Reading, drafts, labels and archiving each have their own switch for each account, all off until you turn them on. One click adds Mailboat to Claude. Spam and Trash are never shared, and nothing is ever sent for you. Settings, AI lists what AI apps asked for over the last 30 days, 10 requests a page.

### Providers

**Pick who does the summaries and who helps you write.**

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/features/ai-dark.png">
  <img src="images/features/ai-light.png" alt="Settings, AI: Apple Intelligence ready on this Mac, with ChatGPT and Claude available to connect" width="800">
</picture>

Choose which AI does what: summaries in the list, summaries above a conversation, and writing. Apple Intelligence keeps everything on the Mac; ChatGPT and Claude use your own sign-in.

## Fun at Inbox Zero

A view with no mail is a place to play. Pick a toy, and after a minute without input a screensaver scene plays over the empty view.

▶ [The Inbox Zero trailer](https://getmailboat.app/video/trailer-toybox.mp4) (28 seconds, with music)

### Bubble wrap

**Pop bubble wrap when your inbox is empty.**

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/features/inbox-zero-bubbles-dark.png">
  <img src="images/features/inbox-zero-bubbles-light.png" alt="An empty label view filled with a sheet of bubbles to pop" width="800">
</picture>

*Animated:* [GIF](images/loops/bubble-wrap.gif) · [MP4](images/loops/bubble-wrap.mp4)

A sheet of bubbles behind the empty view: click one to pop it, or drag across a row. Pop them all and a fresh sheet comes.

### Sky

**A quiet sky behind an empty inbox.**

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/features/inbox-zero-sky-dark.png">
  <img src="images/features/inbox-zero-sky-light.png" alt="An empty view with a soft sky and clouds behind the icon" width="800">
</picture>

It follows the time of day, with the sun or tonight's moon on its way across.

### Screensavers

**Watch a koi pond when your inbox is empty.**

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/features/screensaver-dark.png">
  <img src="images/features/screensaver-light.png" alt="A pixel-art koi pond swimming over an empty view" width="800">
</picture>

*Animated:* [GIF](images/loops/koi-pond.gif) · [MP4](images/loops/koi-pond.mp4)

Eleven scenes (sandscape, a flock of birds, life, rain on glass, koi pond, fireflies, lava lamp, jellyfish, starfield, fireworks and code rain) in six color schemes, or a random one. Start one from the command palette while the view is empty.

### ASCII art

**Every toy and screensaver can be drawn in ASCII art.**

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/features/screensaver-ascii-dark.png">
  <img src="images/features/screensaver-ascii-light.png" alt="Jellyfish drawn in ASCII characters drifting over an empty view" width="800">
</picture>

*Animated:* [GIF](images/loops/jellyfish-ascii.gif) · [MP4](images/loops/jellyfish-ascii.mp4)

Settings, Toybox, Style switches every toy and every screensaver between pixel art and ASCII art.

### Toybox settings

**One settings page has all the toys.**

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/features/toybox-dark.png">
  <img src="images/features/toybox-light.png" alt="Settings, Toybox: pixel art or ASCII art, the choice of toy for the empty view, and the screensaver" width="800">
</picture>

The screensavers, and something to play with behind an empty view: the glow, a pond, bubble wrap or the sky. Each toy can be drawn as pixel art or ASCII art, and so can every screensaver.

### Screensaver scenes and colors

**Choose from eleven screensaver scenes and six color schemes.**

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/features/screensaver-settings-dark.png">
  <img src="images/features/screensaver-settings-light.png" alt="Settings, Toybox, scrolled to the list of screensaver scenes and color schemes" width="800">
</picture>

Pick one scene or a random one, and a color scheme: mono with your accent color, accent, ocean, desert, dusk or forest.

## Reading and finding mail

### One inbox for every account

**All your Gmail accounts in one calm inbox.**

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/features/inbox-dark.png">
  <img src="images/features/inbox-light.png" alt="The unified inbox of two Gmail accounts, with one-line summaries and a sign-in code on a row" width="800">
</picture>

Every account in one list, each with its own color. Threads never merge across accounts, and every action uses the account the mail belongs to.

Settings → Accounts has a switch to leave an account out of All accounts: it keeps its own folders, and search still finds its mail. Another turns an account off without removing it: it stops syncing and its mail is hidden, but stays on your computer.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/features/accounts-dark.png">
  <img src="images/features/accounts-light.png" alt="Settings, Accounts: an account with its switches for using it, showing it in All accounts and its notifications" width="800">
</picture>

### To Reply and Waiting

**See the questions you haven't answered and the ones you're waiting on.**

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/features/to-reply-dark.png">
  <img src="images/features/to-reply-light.png" alt="An email with a question from 4 days ago, with a line above it saying it needs a reply, and a No reply needed button" width="800">
</picture>

To Reply, in the sidebar, lists recent questions from people you've written to that you haven't answered after 3 days, and the Inbox marks them "Needs reply". Waiting lists recent questions you sent that have no answer after 5 days. Dismiss any of them from the open conversation, or turn either list off in Settings → Viewing. Both are worked out on your computer.

### Unsubscribe and Subscriptions

**Leave a mailing list from its email or from Subscriptions.**

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/features/subscriptions-dark.png">
  <img src="images/features/subscriptions-light.png" alt="Subscriptions: mailing lists, each with its address, how many emails it sent and an Unsubscribe button" width="800">
</picture>

*Animated:* [GIF](images/loops/unsubscribe.gif) · [MP4](images/loops/unsubscribe.mp4)

An email from a mailing list that Mailboat can unsubscribe you from has an Unsubscribe button next to Details. Mailboat asks first, then uses the best way the list offers: a one-click request, an email to the list's address, or the list's own page in your browser. Subscriptions, in the sidebar, has the lists you can leave this way that sent you mail in the last 30 days, busiest first.

### Tasks and events from an email

**Turn an email into a Todoist task or a calendar event.**

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/features/task-dark.png">
  <img src="images/features/task-light.png" alt="The New task form over an email, with a title, a due date and notes filled in by Apple Intelligence, and Add to Todoist" width="800">
</picture>

Connect Todoist in Settings → Integrations, then press `⇧T` on an email, or use its menu, to add a task to your Todoist inbox. The task links back to the email in Gmail. Mailboat can add tasks to Todoist, but can't read yours.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/features/event-dark.png">
  <img src="images/features/event-light.png" alt="The New event form over an email, with the title, day and time filled in by Apple Intelligence, a guest, and Add to Calendar" width="800">
</picture>

Create an event… in an email's menu adds an event to the Google Calendar of the account the email is in. It can be over several days. The people on the email are listed as guests, and are only invited if you check Invite.

Apple Intelligence, Claude or ChatGPT can fill in either form from the email, and you can archive the email in the same step.

Mailboat's Todoist integration is not created by, affiliated with, or supported by Todoist.

### Contact photos

**See people's photos next to their mail.**

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/features/contact-photos-dark.png">
  <img src="images/features/contact-photos-light.png" alt="A conversation in the reader, with the sender's photo and your own beside each email, and photos on the rows of the list" width="800">
</picture>

People's photos from your Google contacts show next to their mail, in the list and in the reader. Your own emails show your account's Google profile picture.

### Inbox categories

**See Gmail's Primary, Promotions and other categories as tabs.**

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/features/categories-dark.png">
  <img src="images/features/categories-light.png" alt="The unified inbox with tabs beside its title for Primary, Promotions and Social, Primary open" width="800">
</picture>

*Animated:* [GIF](images/loops/inbox-categories.gif) · [MP4](images/loops/inbox-categories.mp4)

Gmail sorts mail into Primary, Promotions, Social, Updates and Forums. Turn the categories on for an account in Settings → Viewing, pick which ones show, and the Inbox shows Primary on its own, with the rest as tabs beside its title. Mail in a category you don't pick stays in Primary. The Inbox count shows Primary only, and so do the Dock badge and notifications while they're set to Inbox. Off until you turn it on, since Gmail doesn't tell other apps which of its tabs you use.

### Sign-in codes

**Copy a sign-in code in one click.**

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/features/codes-dark.png">
  <img src="images/features/codes-light.png" alt="A sign-in code email, with the code shown as a pill on its row in the list and in a panel with a Copy button" width="800">
</picture>

One-time codes come out of the email as a pill on its row (click it to copy the code), and arrive in a notification that leads with the code and has a Copy button. A code copied with its Copy button stays out of Windows' clipboard history and is marked as sensitive for clipboard managers. Clipboard sync to your other devices is left on (on Windows, a code goes only when sync is automatic).

### Shipment cards

**See a package's status, tracking number and order at the top of the email.**

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/features/shipment-dark.png">
  <img src="images/features/shipment-light.png" alt="A shipping email with a card at the top: shipped with UPS from the store, its expected delivery day, the item, the tracking and order numbers from two emails, and Track package, View order and Copy number" width="800">
</picture>

An email about a package gets a card with what the email gives of its status, carrier, store, item and picture (when the email's images load), expected delivery day, tracking number and order number. An order confirmation gets an "Ordered" card when the store's markup says the order is being processed. The card joins the account's other emails about the same package (an order confirmation, then the shipping and delivery emails), shows the furthest status and the newest expected day any of them gives, and says how many it was built from ("From 3 emails"). Track package opens the carrier's tracking page for the number (UPS, USPS, FedEx, DHL, Canada Post, Royal Mail, OnTrac or Australia Post), Amazon's tracker for an Amazon order, or, when the carrier isn't known, the email's own tracking link, with the site named first. View order opens Amazon's order page, or the store's own order link from the email. It's all found on your computer: no carrier or store is asked for the package's status, and the buttons open their page in your browser only when you click them. There's no card in Spam or Trash.

### Each email's own actions

**Reply to, print, translate or delete one email in a conversation.**

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/features/email-menu-dark.png">
  <img src="images/features/email-menu-light.png" alt="An email in a conversation with Reply, Reply all, Forward and a menu in its header, the menu open with Print this email, Translate, Show original, Mark unread from here, Label this email and Delete this email" width="800">
</picture>

*Animated:* [GIF](images/loops/email-menu.gif) · [MP4](images/loops/email-menu.mp4)

Rest the pointer on an email's header and its date gives way to Reply, Reply all, Forward and a ⋯ menu (a right-click opens the menu too). The menu works on that email alone: print it, translate it (with Apple's translation on your Mac, or the AI you chose for writing when Apple can't do the language), show its original, mark it and the later ones unread, label it, or delete it, with Undo. A deleted email folds into a "1 deleted email · Show" line. A translation is saved with your AI summaries, so it shows again until you close its card. An email with two or more attachments also has a Save all button. While ↑ and ↓ outline an email, ⌘K lists the same actions under "This email".

### Emoji reactions

**React to an email with an emoji.**

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/features/reactions-dark.png">
  <img src="images/features/reactions-light.png" alt="Two emoji reactions under an email, and the smiley's menu of emojis open on the next one" width="800">
</picture>

Gmail's emoji reactions show on the email they answer, with who sent each, instead of as emails of their own. To send one, use the smiley beside Reply, or click someone else's reaction to add the same one. It goes to everyone on the email, and you can undo it until it's sent.

### People on an email

**Rest the pointer on a name for a card with the address.**

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/features/person-card-dark.png">
  <img src="images/features/person-card-light.png" alt="A card under the sender's name in an email: her initial, name and address, a New message button and a search button" width="800">
</picture>

Rest the pointer on a sender's name, or on anyone in an email's Details (or click them there, or press Enter), for a card with their name and address as the email gives them. Copy the address, start a new message to them, or search their emails. The card shows only what the email says. An email you sent shows its Bcc in Details too.

### Images in an email

**Right-click an image in an email to see it in Quick Look.**

On the Mac, right-clicking an image in an email offers Quick Look, above Save Image and Copy Image. Quick Look shows the image in the system's Quick Look panel, and its Open with Preview button opens it in Preview, where you can print it.

### Mute

**Mute a conversation, and its new replies skip the Inbox.**

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/features/mute-dark.png">
  <img src="images/features/mute-light.png" alt="A muted conversation open from All Mail, with a line above it saying new replies skip the Inbox and don't notify, and an Unmute button" width="800">
</picture>

Mute (in the conversation's ⋯ menu, ⌘K, the Message menu, or the M key) archives the conversation and labels it `Mailboat: Muted` in Gmail. While Mailboat is open, new replies to it are archived as they arrive and don't notify, and when it opens it catches up on replies that came while it was closed. As in Gmail, a reply sent to you alone, or one that adds you to To or Cc, still comes back to the Inbox. Unmute, or remove the label in Gmail, to undo it. Gmail's own apps don't know about it, so its phone app still notifies.

### Search

**Search all your Gmail accounts at once.**

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/features/search-dark.png">
  <img src="images/features/search-light.png" alt="Search results for a sender, listed from every account" width="800">
</picture>

Instant local search across all accounts, with Gmail's own operators (from:, has:attachment and the rest) merged in as the answer arrives. Your computer answers `from:`, `to:`, `cc:`, `bcc:` and `subject:` itself, with or without other words beside them, so those searches work offline too. Return (or ↓, once the recent searches are put away) goes to the results with the first one highlighted, or to the open conversation when it's among them; with no results it stays in the box. Esc puts away the recent searches when they show, then clears the search, then goes back to the list, and `/` selects the text so typing replaces it. Words in quotes match as a phrase, and conversations whose subject or people match are listed first.

### Search options

**Fill in a form when you don't know Gmail's search words.**

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/features/search-options-dark.png">
  <img src="images/features/search-options-light.png" alt="The search form under the search box, with both accounts chosen, a sender in From, a word in Subject and Has an attachment ticked, and the search they wrote in the box above" width="800">
</picture>

*Animated:* [GIF](images/loops/search-options.gif) · [MP4](images/loops/search-options.mp4)

The button at the right end of the search box, ⌘/ (Ctrl+/ on Windows and Linux) or ⌘K opens a form like Gmail's: From, To, Subject, Has the words, Doesn't have, Size, Date within, Search in and Has an attachment, with the accounts to search as chips at the top. Each field writes its part of the search into the box as you fill it in, and typing in the box fills in the fields, so you can use either. From and To suggest people from your mail. The accounts are written as `account:`, Mailboat's own search word, which a saved search keeps too, so one can cover two of your three accounts. Search, or Save search… to keep it in the sidebar.

### Find in a conversation

**⌘F finds text in every email of the open conversation.**

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/features/find-dark.png">
  <img src="images/features/find-light.png" alt="The find bar over a conversation: a match is marked in the open email, and a closed email says it has 1 match" width="800">
</picture>

Press ⌘F (Ctrl+F on Windows and Linux) to find text in the open conversation, and ⌘G and ⇧⌘G for the next and previous match. It searches the closed emails too, and opens one when you get to a match there.

### Saved searches

**Keep a search in the sidebar as a folder.**

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/features/saved-searches-dark.png">
  <img src="images/features/saved-searches-light.png" alt="A saved search for one account being edited in place, its search in the search box, with an account picker, Cancel, Save as new and Save, under the sidebar's Saved searches" width="800">
</picture>

*Animated:* [GIF](images/loops/saved-searches.gif) · [MP4](images/loops/saved-searches.mp4)

Save a search such as `in:inbox label:Waiting` from its results (Save search in the list's heading), from ⌘K or from the + beside Saved searches, and it opens like a folder. Unlike a label's view, `in:inbox label:Waiting` lets a conversation go once it's archived. A search the cache can answer (`in:`, `is:`, `label:`, `from:`, `to:`, `cc:`, `bcc:` and `subject:` terms, without `OR` or brackets) opens at once from your computer, works offline and can show a count, and asks Gmail only for older matches as you scroll past the cached ones; any other search asks Gmail, and its row shows a cloud where the count would be. A saved search covers every account or just one. Its menu (right-click or ⋮) edits the search in place as the results change, renames it, picks its count (unread, all or none), moves it, or deletes it, with Undo. Saved searches are kept on your computer until you delete them or delete all data; one saved for a single account goes when you remove that account.

## Writing and sending

### Templates

**Save an email you write often and fill in the parts that change.**

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/features/templates-dark.png">
  <img src="images/features/templates-light.png" alt="Fill in for a change-control template, with a date and time, a choice and a list of changes, over a new message" width="800">
</picture>

*Animated:* [GIF](images/loops/templates.gif) · [MP4](images/loops/templates.mp4)

A template holds an email's text, and can also set its From address, the people it goes to and its subject. Its fields are filled in each time it's used: text, a list (each line becomes a paragraph, or a bullet in a list, when the field is alone in its paragraph or bullet; elsewhere the lines are joined by line breaks), a date or a date and time in the format chosen where it appears, a choice, or a first name or today's date filled in for you. Start a new message from one in the command palette (⌘K), or put one into what you're writing from the Templates button (⇧⌘T), where it goes in at the cursor. A field left empty stays highlighted, and Send asks about it first. Make and edit templates in Settings → Templates, or save what you're writing, or an email you sent (from its menu), as one. They're kept on your computer, for all your accounts.

### Images in the message

**Drop or paste an image right into what you're writing.**

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/features/compose-image-dark.png">
  <img src="images/features/compose-image-light.png" alt="A reply with a picture pasted into its text, selected, with a bar under it offering Small, Best fit, Original size and Remove" width="800">
</picture>

*Animated:* [GIF](images/loops/compose-image.gif) · [MP4](images/loops/compose-image.mp4)

Drop a PNG, JPEG, GIF or WebP into the text, or paste one copied on its own (a screenshot, say), and it goes where you dropped it, or at the cursor, inside the email. Other dropped files still attach, and copied web content pastes as it is. Click the image for Gmail's three sizes, Small, Best fit (the default) and Original size, or Remove. The image itself is never scaled, and images count toward Gmail's 25 MB limit along with the attachments.

### Replies that stay in view

*Animated:* [GIF](images/loops/reply-stays.gif) · [MP4](images/loops/reply-stays.mp4)

A reply you're writing stays at the bottom of the conversation as it grows, until you scroll up or click or press a key on an email above it. Scroll back down to the end and it stays there again.

### Your own mail server

**Send from your own domain's address through its own mail server.**

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/features/mail-server-dark.png">
  <img src="images/features/mail-server-light.png" alt="The form for an address sent through its own mail server: the address and name, Reply-To, the server and port, TLS or STARTTLS, the user name and password, Test connection, Cancel and Save" width="800">
</picture>

Gmail is ending "Send mail as" for addresses at other providers. Settings → Accounts → "Send through your own mail server" adds such an address to a Gmail account: its From name, an optional Reply-To, the server, port and encryption (TLS from the start or STARTTLS), and the user name and password, which go in your system's keychain. Test connection signs in and sends nothing. The address shows in the From list, and can be the account's default. An email sent from it goes through that server, and a copy is put in the Gmail account's Sent, in its conversation, so Gmail still keeps everything. If Gmail can't take the copy at once, Mailboat keeps it and tries again.

### Send and archive

**Answer an email and archive it in one step.**

The arrow beside Send, or ⇧⌘↩ (Ctrl+Shift+Enter on Windows and Linux), sends a reply or a forward and archives its conversation. Undo brings back both.

### A check before you send

**Send asks when something looks forgotten.**

A line above Send asks first when a new message has no subject, when you mention an attachment that isn't there, and when you reply to everyone on an email you were Bcc'd on. Its button fixes the problem, or you can send anyway.

### Cc, Bcc and quotes from the keyboard

Tab goes from To to the subject. ⇧⌘C and ⇧⌘B open Cc and Bcc, and ⇧⌘9 starts a block quote (Ctrl+Shift+C, Ctrl+Shift+B and Ctrl+Shift+9 on Windows and Linux).

### Send again

**Send an email again with its attachments.**

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/features/send-again-dark.png">
  <img src="images/features/send-again-light.png" alt="A copy of a sent invoice in a new message, with a note that it includes the file from the original" width="800">
</picture>

Send again on a conversation you wrote in opens a new message from the first email you sent there: from the same address, to the same people, with its subject, text and files, ready to change. A note above the files says they came from the original, with a button to remove them, and says so when something couldn't come along: a Bcc list Gmail couldn't return, or an address that is no longer yours (the account's default address takes its place). The original stays as it was.

### Outside recipients

**See who's outside your organization before you send.**

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/features/outside-dark.png">
  <img src="images/features/outside-light.png" alt="A reply all with a recipient on Cc marked as outside the organization, and a note above the message" width="800">
</picture>

On a Google Workspace account, a recipient is marked as you write, with a note above the message, when their address isn't at your address's domain or one of your aliases' domains and they aren't in your Contacts or Other contacts. Gmail has a similar warning. Each account can turn it off in Settings, Accounts.

### Print

**Print a whole conversation.**

Print… (⌘P, or Ctrl+P on Windows and Linux) prints every email in the conversation, oldest first, each under its sender, recipients and date, in its original colors on white, with its attachments named.

### Suggestions you can tidy

A × on a suggested address, or Shift+Delete, takes it out of the To, Cc and Bcc suggestions. Settings, Composing lists the addresses removed, each with Restore. Your Google contacts aren't changed.

## Privacy

### Privacy page

**One page lists everything that leaves your computer.**

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/features/privacy-dark.png">
  <img src="images/features/privacy-light.png" alt="Settings, Privacy: each thing that leaves the computer, what is sent and when, with a button to the setting that decides it" width="800">
</picture>

Each thing that leaves the computer (Google, image hosts, updates, the AI you chose), and the AI apps you allow, which read through Mailboat on this computer: what is sent and when, and a button to the setting that decides it. Below that, what stays on the computer.

### Suspicious mail

**Get a warning when a sender or a link looks like something it isn't.**

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/features/suspicious-dark.png">
  <img src="images/features/suspicious-light.png" alt="A red warning above an email whose sender's address imitates a client's, with Report spam and Dismiss" width="800">
</picture>

A warning can show above an email when its sender's domain imitates one you know, or when a link shows one web address and goes to another. Report the email as spam from there, or dismiss the warning. It's worked out on your computer, with no lookup service.

### Encrypted cache

The mail database, and the attachments and images Mailboat downloads, are encrypted on your computer, with a key kept in your system's keychain. An attachment you open in another app or in Quick Look, or an email's image you open in Quick Look, gets an unencrypted copy, which Mailboat tries to delete when it quits and each time it starts; on Windows, a copy another app still has open stays until that app lets go of it and Mailboat next quits or starts. Attachments you save to Downloads aren't encrypted.

### Notifications

**Notifications that show as much as you want.**

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/features/notifications-dark.png">
  <img src="images/features/notifications-light.png" alt="Settings, Notifications: notify about the Inbox or all new mail, and show everything, the sender only, or just New email" width="800">
</picture>

New-mail notifications can show everything (the sender, the subject and a sign-in code), the sender only, or just "New email", since they stay in the system's list where anyone at the computer can read them. The last two leave out the subject and the code. With more than one account, all three name the account the mail came to. Each account's notifications can be turned off in Settings → Accounts, and quiet hours turn them all off between the times you choose, every day.

A notification about one conversation has buttons to archive it, mark it as read or reply, and a click on it opens the conversation.

### Links without tracking codes

Every web link in an email loses the tracking codes the app knows (`utm_` and the click IDs common ad and mailing services add) before it opens, and in the address shown on hover. Codes a link needs to work, such as an unsubscribe token, stay.

## Fast

▶ [The speed trailer](https://getmailboat.app/video/trailer-fast.mp4): search, swipes, shortcuts and the
command palette (28 seconds, with music)

### Command palette

**Press ⌘K to find any action.**

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/features/palette-dark.png">
  <img src="images/features/palette-light.png" alt="The command palette open over a conversation, listing Reply, Archive, Labels and more with their shortcuts" width="800">
</picture>

⌘K opens the command palette, with the actions for the conversation in front of you and the shortcut for each.

### Swipes

**Swipe a conversation to archive it, and press a key to undo.**

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/features/list-dark.png">
  <img src="images/features/list-light.png" alt="Settings, List: row density, lines of preview, and what swiping left and right does" width="800">
</picture>

*Animated:* [GIF](images/loops/swipe-archive.gif) · [MP4](images/loops/swipe-archive.mp4)

*Up close, slowed down:* [GIF](images/loops/swipe-archive-closeup.gif) · [MP4](images/loops/swipe-archive-closeup.mp4). The button grows out of the row as one shape, parts from it like liquid glass and springs, then fills until it lights up.

Two fingers to the left on a conversation archives it from the Inbox (anywhere else it moves it to Trash), and a toast offers Undo, with its key, ⌘Z (Ctrl+Z on Windows and Linux), shown in the button; z works as well. Several toasts can wait at once, each with its own Undo, and ⌘Z undoes the newest first. What each swipe does is yours to choose in Settings, List, where rows can also be compact, default or roomy, with no, one or two lines of preview.

### Keyboard shortcuts

**Gmail's keyboard shortcuts work here, and ? lists them.**

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/features/shortcuts-dark.png">
  <img src="images/features/shortcuts-light.png" alt="The keyboard shortcuts sheet open over the inbox" width="800">
</picture>

Gmail's own keys (j and k, e, #, g then i, c, r) plus the extras, in a sheet one question mark away. `v` moves a conversation, and `=` and `-` mark it important or not important.

### Read with the keyboard

*Animated:* [GIF](images/loops/reader-keyboard.gif) · [MP4](images/loops/reader-keyboard.mp4)

Press → or Enter on an open conversation, then ↑ and ↓ move between its emails and the reply you're writing, and → and ← open and close an email. ← on a closed email or on the reply, or Esc, goes back to the list; in the reply's text, Esc first steps out to the conversation. Screen readers name each email as ↑ and ↓ reach it (its sender and date, and whether it's unread, a draft or collapsed), and the reply too.

### Keyboard settings

**One page lists every shortcut.**

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/features/keyboard-dark.png">
  <img src="images/features/keyboard-light.png" alt="Settings, Keyboard: the full list of shortcuts" width="800">
</picture>

## Make it yours

### Appearance

**Choose light or dark, an accent color and an app icon.**

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/features/appearance-dark.png">
  <img src="images/features/appearance-light.png" alt="Settings, Appearance: theme, accent color, text size and a choice of app icons" width="800">
</picture>

Light, dark or follow the system; seven accent colors; four text sizes; seventeen app icons for the Dock; and a transparency control for how much of what's behind the window shows through.

In the light theme an open email sits on white, which nearly every email is made for, with a little of the wallpaper showing as the transparency control allows. In dark mode an email's colors are adjusted to match. Settings, Viewing, Email colors set to Original shows formatted emails on white as their senders made them, in either theme; plain text still follows the theme. A sender you switch to original or adapted colors in the reader keeps that choice.

### Keeps running

**Close the window and new mail still arrives.**

On the Mac, closing the window keeps Mailboat running in the Dock, as Apple Mail does, so it keeps syncing and notifying until you quit (⌘Q). Click the Dock icon, a notification or an email link to bring the window back. On Windows it's a choice, in Settings → General → System: with it on, closing the window leaves an icon in the notification area to open or quit the app. Settings → General → System has Open at login (macOS 13 and later, and Windows), which the system keeps, so you can change it there too, and the default email reader.

### Updates

**Updates that tell you what's new.**

By default the app checks for a new version at launch and about once a day (Settings, General can turn that off), and it never installs one by itself. The update notice's What's new shows the version's page in the app, with pictures. After an update the page shows once when the app starts, which you can turn off. Settings, General can switch to the Beta channel, for test versions first. The Mac app is one download for Intel and Apple silicon Macs; Intel Macs are supported until Apple stops their security updates. Linux has a `.deb`, an `.rpm` and an AppImage, each for x86-64 and Arm, and all three update themselves.

### Feedback

Give feedback on GitHub, in ⌘K and in the Mac's Help menu, opens a page in your browser where you can report a problem or ask for a feature.

### Open-source licenses

**See the license of every package the app is built with.**

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/features/licenses-dark.png">
  <img src="images/features/licenses-light.png" alt="The Open-source licenses sheet over Settings, General: a searchable list of packages, each with its license, and how many Rust crates and JavaScript packages there are" width="800">
</picture>

Settings, General, Open-source licenses lists each package in the app with its version and license, searchable, and shows each license's text. It reads a file that comes with the app.
