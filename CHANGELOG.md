# Changelog

## 0.7.0-beta.8

### Fixes

- On macOS and Linux, the app no longer crashes when another program opens its mail cache.
- A conversation opens at its first unread email on a busy computer too. It could stay at the top instead.
- Keys pressed in a dialog no longer act on the mail behind it. This could happen after you clicked a button that then went away.
- On Windows, clicking a notification in the notification center opens its conversation.
- On KDE, the window's title bar shows the app's icon.
- Reactions line up with the text of an open email, and a very short email no longer has empty space under it.
- When AI fills in a task or an event, it no longer puts its own instructions in the notes.
- Error messages no longer start with internal wording such as "invalid input:".

## 0.7.0-beta.7

### New

- **To Reply and Waiting.** The sidebar lists recent questions from people you've written to that you haven't answered after 3 days, and ones you sent that have no answer after 5. The Inbox marks the ones to answer with "Needs reply". Dismiss any of them from the open conversation, or turn either list off in Settings → Viewing.
- **Emoji reactions.** Gmail's emoji reactions show on the email they answer, with who sent each, instead of as emails of their own. To react to an email, use the smiley beside Reply, or click someone else's reaction. Everyone on the email sees it, and Undo takes it back until it's sent. Reply and Forward answer the email rather than the reaction, and AI and AI apps read reactions as part of the email they answer.
- **A warning about suspicious mail.** It shows above an email whose sender's address imitates one you know, or whose link goes to a different site than it says. Report the email as spam from there, or dismiss the warning.
- **Find in a conversation.** Press ⌘F (Ctrl+F on Windows and Linux) to find text in the open conversation. It searches the closed emails too, and opens one when you get to a match there.
- **Buttons on notifications.** A new-mail notification about one conversation has Archive, Mark as read and Reply. On Windows, clicking it now opens the conversation too.
- **Send and archive.** Send a reply or forward and archive its conversation in one step, from the arrow beside Send or with ⇧⌘↩ (Ctrl+Shift+Enter on Windows and Linux).
- **Keep running on Windows.** The app can keep running when you close its window, with an icon in the notification area to open or quit it. Turn it on in Settings → General.

### Accounts

- Settings → Accounts has three new switches for each account:
  - Turn an account off without removing it. It stops syncing and its mail is hidden, but stays on your computer.
  - Leave an account out of All accounts. It keeps its own folders, and search still finds its mail.
  - Turn notifications off for one account.
- Mail you sent from another address of your account now shows as "me", with your own picture.

### Reading and organizing

- Mark a conversation as important, or not important, from its menus, ⌘K or with Gmail's keys: `=` or `+` for important, `-` for not important.
- An email with two or more attachments has a Save all button that saves them all to Downloads.
- Saved searches in the sidebar have more room for their names. The account's ring is gone (point at a search to see which account it's for), and the cloud on a search that only Gmail can answer sits where a count would be.
- The toolbar's More menu now has Send again, Create a task and Create an event, and shows each item's shortcut key.
- A calendar event made from an email can now be over several days. When AI fills in the form, it takes both days from a range like "16–23 May".
- The notices at the bottom of the window now stack, so you can still undo sending an email after you archive something or send another. ⌘Z (Ctrl+Z on Windows and Linux) undoes the newest first.

### Writing

- Send now asks first when a new message has no subject, when you mention an attachment that isn't there, and when you reply to everyone on an email you were Bcc'd on.
- If a conversation already has a saved draft reply, Reply opens that draft instead of starting another.
- If the connection to Gmail breaks while a message is being sent, the app now says it may have been sent, so you can check before sending it again.
- A reply that couldn't be sent, or whose send was undone, no longer replaces another reply started in the same conversation meanwhile.
- A reply's saved draft can no longer be opened, and sent a second time, while the reply is being sent.

### Fixes

- A long right-click menu no longer runs off the top of the window. In a window too short for it, the menu scrolls.
- The note above a muted conversation lines up with the AI summary and the emails below it.
- Two files with the same name, saved to Downloads at the same moment, no longer replace each other.
- If you change a conversation in the window while an AI app changes it too, and Gmail refuses both changes, the conversation now goes back to how it was.

### Security and privacy

- On Linux, a malformed message from another program can no longer stop the app's desktop notifications or make it use up memory.
- The libraries the app uses for network connections and for unpacking updates are up to date.

## 0.7.0-beta.6

### New

- **Create a task from an email.** Press `⇧T` (Shift+T), or use the email's menu, to add a task to Todoist. You can archive the email in the same step. Apple Intelligence, Claude or ChatGPT can suggest the title, due date and notes. Connect Todoist in Settings → Integrations.
- **Create an event from an email.** Right-click an email and choose Create an event… to add it to your Google Calendar. The form starts with the email's subject, people and text. Apple Intelligence, Claude or ChatGPT can suggest the title, time and place. The people are listed as guests, and are only invited if you check Invite.

### Settings

- The explanations in Settings are shorter, and settings that are clear on their own no longer have one.

## 0.7.0-beta.5

### Linux

- On Fedora 45, the app can update itself again. Canceling the password prompt for an `.rpm` update now stops the update instead of asking another way.
- On KDE, Settings → General says when the app is already the default for email links.

### AI

- ChatGPT works with Codex 0.180.
- On Windows, the app looks for the current ChatGPT app's Codex first, before an old copy that an update left behind.
- After an update of the ChatGPT or Claude app, the app finds the new copy without a restart.

## 0.7.0-beta.4

### Labels and Undo

- Undo of a move to Trash brings a conversation that was in the Inbox back to the Inbox. Before, it came out of the Trash but stayed only in All Mail.
- Undo of Report spam puts a conversation back where it was. Before, an archived one went to the Inbox.

### Security and privacy

- On Windows, choosing to delete the app's data when you uninstall also deletes the sign-ins and keys it saved in Credential Manager.
- Settings → Privacy is shorter and easier to read.

## 0.7.0-beta.3

### New

- **Move to.** Press V or use its button in the toolbar to file a conversation in one step: pick a label, or type a new one, and it takes the place of the conversation's other labels and the Inbox, as in Gmail. Inbox, Spam and Trash are in the same menu, and one Undo puts everything back. A muted conversation stays muted.

### Import from Apple Mail

- The first screen says it reads Apple Mail exports and starts at the choice of account. The steps to export from Mail open on request.
- While it imports, only the list of mailboxes scrolls, finished mailboxes can be hidden, and an email has its own bar only when it's large. A mailbox no longer shows as done before the export has been read through.
- The report says when copies became one email in Gmail, and when an email was skipped because it's empty.
- An email with no sender is skipped and named in the report, where you can import it anyway. An email with several senders goes in with the first.
- When you run an import again, emails that are still in Gmail only get their labels added.

### Labels and Undo

- Undo pressed before Gmail has answered now reaches Gmail before most changes you make next. Before, it could arrive after those changes and reverse them too.
- Undo puts a conversation back where it was even while other changes are on their way to Gmail. Before, Undo of Mute could leave it out of the Inbox, and Undo of Move to Inbox could archive one that came from the Trash.
- In the label picker, Return on the Create button now creates the label. Before, if one existing label matched what you typed, Return added or removed that one instead. Return on a focused label changes that label, and the arrow keys return to the text field.
- In a long list of labels, the label picker scrolls to the label the arrow keys highlight, and a mouse pointer resting on the list no longer takes the highlight when the list scrolls. The command palette's highlight now also follows a slowly moving pointer.

### Writing

- A draft you have open is saved as a new draft if it was deleted or sent somewhere else, instead of failing to save.
- What you write while an update downloads is saved before the app restarts, and installing an update waits for a message that's being sent or was just closed.
- A blank line made with Shift+Enter is kept when the email is sent, and a reopened draft or a copy from Send again shows the blank lines the email has.
- Blank lines in a signature or a vacation reply written in Settings are kept in the emails people get.
- A click in the subject of a message or a template puts the cursor where you clicked, even when the app is busy.
- A forward can no longer pick up another email's file if the original is deleted while you're writing.

### Fixes

- A swipe that starts in the gap between two conversations, just beside a conversation, or on the button of an open one, now moves the conversation instead of doing nothing.
- With newer versions of the system's web engine, Reply with AI in a short reading pane once more scrolls the reply to the top of the pane, with the writing assistant at its top.
- Changing a single email no longer makes an archived conversation look as if it's in the Inbox for a moment.

### Security and privacy

- The library that cleans email HTML is updated to a version with a security fix.
- An email opened just as its conversation moves to Spam or the Trash follows their stricter image rules.

## 0.7.0-beta.2

### Import from Apple Mail

- Importing mail into Gmail no longer stalls on its first email with "Gmail can't be reached".

## 0.7.0-beta.1

### Import from Apple Mail

- Reads an export the way Apple Mail writes it: a mailbox Mail split into parts imports as one, mailbox names show the slashes Mail swapped out, and a mailbox Mail is still exporting is left out.
- Offers the other exports saved beside the one you picked, and says how to export subfolders.
- Shows a bar while it counts the emails, scrolls only the list of mailboxes, and has a checkbox to choose every mailbox or none.
- Imported emails are no longer marked as read unless you ask.

## 0.7.0-beta.0

### New

- **Unsubscribe from a mailing list from the email itself.** The button beside Details asks first, then sends the list's own unsubscribe request or email, or opens its page in your browser.
- **Subscriptions.** A view in the sidebar lists the mailing lists you can unsubscribe from that sent you mail in the last 30 days, busiest first, each with its Unsubscribe button.
- **Contact photos.** Your Google contacts' photos show beside their names in the conversation list and the reader, and your own Google profile picture on the emails and drafts you write.
- **Import Mail…** (in the File menu and ⌘K) adds emails from an Apple Mail export to a Gmail account, with its mailboxes as Gmail labels, and keeps going in the background while you use the app.
- **What's new in the app.** The update notice's What's new, Settings → About, the Help menu and ⌘K show the version's page from the website in a sheet. After an update, the app shows it when it starts, once that version's page is on the website; you can turn this off in Settings → About.
- **AI apps can label and archive.** AI apps such as Claude can label and archive conversations, each allowed per account in Settings → AI → AI apps.

### Reading and writing

- A translation shown above an email is saved like a summary, so it shows again after the app restarts.
- In the composer and the template editor, Tab from To skips the Cc and Bcc buttons (and, in a reply, the reply-kind menu) on its way to the subject or the text, as in Gmail. ⇧⌘C and ⇧⌘B (Ctrl+Shift+C and Ctrl+Shift+B on Windows and Linux) open Cc and Bcc with the cursor in them, as clicking them now does too, and block quote moves to ⇧⌘9.
- Return (or ↓) in the search box now waits for Gmail's results when nothing in the cache matches, then moves to them.

### Fixes

- Drafts, in the sidebar's count and in the list, leaves out drafts in Spam or Trash, so a draft left in a conversation that went to Spam no longer shows a count with nothing to open.
- Signing an account in again can no longer be undone by an older sign-in that was still finishing in the background.
- On Linux, a notification service that stops answering no longer holds up later notifications or taking them back, and one that takes its place is used right away.
- The shipment card now shows for emails that name the carrier in parentheses after "Tracking number", or that label a number in a carrier's format "Shipping number".
- Settings → Rules now has numbered pages, like the AI apps log, so you can go straight to a page, and in a narrow window the page buttons wrap instead of being cut off.
- The vacation responder's banner stays easy to read over the toys in an empty view.

### Security and privacy

- Email images downloaded by the app no longer go through a proxy, which could let an image reach a device on your own network.

## 0.6.0

### New

- **Linux.** The app runs on Linux, as a `.deb`, an `.rpm` or an AppImage (x86-64 and Arm), and updates itself there as on the Mac and Windows. It follows the desktop's light or dark theme. On desktops that pass a click on (GNOME, KDE and most others), clicking a notification opens its conversation and brings the window forward. The `.deb` and `.rpm` can be the default email app, and ChatGPT runs fenced in with bubblewrap where it's installed and allowed. Signing in needs the desktop's keyring, such as GNOME Keyring or KWallet. Settings has no Transparency on Linux, since the window isn't see-through, and a saved file is shown with "Show in Folder".
- **Send from your own address** through its own mail server, with a copy of the sent email put in Gmail's Sent when Gmail takes it.
- **Mute a conversation.** Press M or use the conversation's menu. A muted conversation leaves the Inbox, and while the app is open, new replies skip the Inbox and don't notify, unless one is sent to you alone or newly adds you to To or Cc.
- **Search options.** A form under the search box (⌘/) for From, To, Subject, words, size, date, where to look and which accounts, which writes the search for you. A new `account:` term picks the accounts a search covers.
- **Open at login.** A new switch in Settings → General → System starts the app when you log in (Mac and Windows), next to the default email reader. On the Mac, closing the window keeps the app running, so it keeps syncing mail and showing notifications until you quit.
- **A writing style for each account.** Set one in Settings → AI, such as "friendly and professional" for work, and the AI writing assistant follows it when it drafts an email from that account.
- **Quick Look.** On the Mac, the eye on an attachment opens the Mac's Quick Look panel, as Space does in Finder, and right-clicking an image in an email offers Quick Look too. Its Open with Preview button opens the image in Preview, where it can be printed. The panel closes when the app quits or the app's downloaded files are deleted.

### Search

- A search made only of search words such as `in:trash`, `is:unread`, `label:` or `from:` now finds the right mail even offline, instead of looking for those words in the text.
- Searches with `subject:`, `to:`, `cc:` or `bcc:` find matching mail already on your computer at once, offline too, and a saved search made only of such terms shows a count. Words typed next to a search's terms, such as `from:maya notes`, no longer turn the terms into plain words.
- A changed search no longer shows "No matches" for a moment before its results: the list says it's searching Gmail until Gmail answers.

### Offline

- Lists and other mail already on the computer now load while it's offline, instead of waiting for the connection. An email, invitation, rule or vacation reply that couldn't reach Gmail while offline is read again once the connection is back.
- Changes in Settings, such as an account's color, are saved right away while offline instead of waiting for the connection, and an attachment that was already downloaded opens. Settings that live in Gmail, such as filters and the vacation reply, say they couldn't be saved instead of waiting with no message.
- Clearing the cache says it needs the connection when offline, instead of waiting, and no longer waits for mail to load again before it finishes.

### Accounts and sync

- After switching to a different Google OAuth client, each account now asks you to sign in again instead of failing to sync.
- After you sign back in to an account Google signed out, an empty list that couldn't load older mail tries again by itself.
- Sync now paces Gmail requests by what Google charges for them today, retries included, and makes fewer requests after emails are deleted for good, such as when Spam or Trash is emptied.
- New mail now notifies even when a later part of the same sync fails, such as downloading recent emails ahead of time.
- The sync log now says how long ago new mail arrived when a sync picks it up, which helps tell whether late mail was slow to reach Gmail or slow to sync.

### Window and Settings

- On the Mac, the unread count now shows on the Dock icon.
- Opening the app again while it's open asks its window to come forward, on Windows too.
- An email you sent now shows its Bcc in Details and on the line under its sender.
- Settings → Privacy is shorter and easier to read, and still lists everything that leaves your computer and everything that stays on it.

### Fixes

- Label names show exactly as Gmail has them, in the sidebar, menus and saved-search names, and creating or renaming a label sends the name as you typed it.
- On macOS, the app now adds its menus to the menu bar it shows at launch instead of replacing the whole bar, which may stop old menu names from staying drawn under the new ones.
- When an already archived conversation is archived together with an Inbox one, Undo now moves only the Inbox one back.
- A conversation that's open while the cache is cleared now closes, instead of showing "not found" in the reader.
- The shipment card now reads a tracking number written in groups with spaces as one number, not only the part before the first space.
- An attachment that opens or saves at once no longer flashes "Opening…".
- The gray box of a blocked or missing image no longer offers to save or copy it.
- An attachment or image still downloading when you delete all data or clear the cache no longer leaves an opened copy on disk.

### Updates and installs

- Installing an update usually no longer checks for it a second time first.
- Uninstalling with winget on Windows no longer opens the uninstaller's window. The app's data stays unless you ask for it to be deleted.

## 0.6.0-beta.6

### Accounts

- After you sign back in to an account Google signed out, an empty list that couldn't load older mail tries again by itself.

## 0.6.0-beta.5

### Accounts

- After switching to a different Google OAuth client, each account now asks you to sign in again instead of failing to sync.

## 0.6.0-beta.4

### Search

- Searches with `subject:`, `to:`, `cc:` or `bcc:` find matching mail already on your computer at once, offline too, and a saved search made only of such terms shows a count. Words typed next to a search's terms, such as `from:maya notes`, no longer turn the terms into plain words.
- A changed search no longer shows "No matches" for a moment before its results: the list says it's searching Gmail until Gmail answers.

## 0.6.0-beta.3

### New

- **Send from your own address** through its own mail server, with a copy of the sent email put in Gmail's Sent when Gmail takes it.

### Reading and Settings

- An email you sent now shows its Bcc in Details and on the line under its sender.
- Settings → Privacy is shorter and easier to read, and still lists everything that leaves your computer and everything that stays on it.

### Updates and installs

- Installing an update no longer checks for updates a second time.
- Uninstalling with winget on Windows no longer opens the uninstaller's window. The app's data stays unless you ask for it to be deleted.

## 0.6.0-beta.2

### New

- **Linux.** The app runs on Linux, as a `.deb`, an `.rpm` or an AppImage (x86-64 and Arm), and updates itself there as on the Mac and Windows. It follows the desktop's light or dark theme. On desktops that pass a click on (GNOME, KDE and most others), clicking a notification opens its conversation and brings the window forward. The `.deb` and `.rpm` can be the default email app, and ChatGPT runs fenced in with bubblewrap where it's installed and allowed. Signing in needs the desktop's keyring, such as GNOME Keyring or KWallet. Settings has no Transparency on Linux, since the window isn't see-through, and a saved file is shown with "Show in Folder".

### Window and Settings

- Opening the app again while it's open asks its window to come forward, on Windows too.
- Settings → General puts Open at login and the default email reader together under System, and no longer explains that closing the window on a Mac keeps the app running.

## 0.6.0-beta.1

### New

- **Mute a conversation.** Press M or use the conversation's menu. A muted conversation leaves the Inbox, and while the app is open, new replies skip the Inbox and don't notify, unless one is sent to you alone or newly adds you to To or Cc.
- **A writing style for each account.** Set one in Settings → AI, such as "friendly and professional" for work, and the AI writing assistant follows it when it drafts an email from that account.
- **Quick Look.** On the Mac, the eye on an attachment opens the Mac's Quick Look panel, as Space does in Finder, and right-clicking an image in an email offers Quick Look too. Its Open with Preview button opens the image in Preview, where it can be printed. The panel no longer has "[DEBUG]" in its title, and it closes when the app quits or the app's downloaded files are deleted.

### Offline

- Lists and other mail already on the computer now load while it's offline, instead of waiting for the connection. An email, invitation, rule or vacation reply that couldn't reach Gmail while offline is read again once the connection is back.
- Changes in Settings, such as an account's color, are saved right away while offline instead of waiting for the connection, and an attachment that was already downloaded opens. Settings that live in Gmail, such as filters and the vacation reply, say they couldn't be saved instead of waiting with no message.
- Clearing the cache says it needs the connection when offline, instead of waiting, and no longer waits for mail to load again before it finishes.

### Sync

- Sync now paces Gmail requests by what Google charges for them today, retries included, and makes fewer requests after emails are deleted for good, such as when Spam or Trash is emptied.
- New mail now notifies even when a later part of the same sync fails, such as downloading recent emails ahead of time.

### Fixes

- Label names show exactly as Gmail has them, in the sidebar, menus and saved-search names, and creating or renaming a label sends the name as you typed it.
- On macOS, the app now adds its menus to the menu bar it shows at launch instead of replacing the whole bar, which may stop old menu names from staying drawn under the new ones.
- When an already archived conversation is archived together with an Inbox one, Undo now moves only the Inbox one back.
- A conversation that's open while the cache is cleared now closes, instead of showing "not found" in the reader.
- An attachment that opens or saves at once no longer flashes "Opening…".
- The gray box of a blocked or missing image no longer offers to save or copy it.
- An attachment or image still downloading when you delete all data or clear the cache no longer leaves an opened copy on disk.

## 0.6.0-beta.0

### New

- **Search options.** A form under the search box (⌘/) for From, To, Subject, words, size, date, where to look and which accounts, which writes the search for you. A new `account:` term picks the accounts a search covers.
- **Open at login.** A new switch in Settings → General starts the app when you log in (Mac and Windows). On the Mac, closing the window keeps the app running, so it keeps syncing mail and showing notifications until you quit.

### Search

- A search made only of search words such as `in:trash`, `is:unread`, `label:` or `from:` now finds the right mail even offline, instead of looking for those words in the text.

### Window and notifications

- On the Mac, the unread count now shows on the Dock icon.

### Fixes

- The shipment card now reads a tracking number written in groups with spaces as one number, not only the part before the first space.
- The sync log now says how long ago new mail arrived when a sync picks it up, which helps tell whether late mail was slow to reach Gmail or slow to sync.

## 0.5.0

### New

- **Saved searches.** Save a search to keep it in the sidebar under Saved searches. One that uses only the common `in:`, `is:`, `label:` and `from:` searches opens at once, works offline, can show a count, and updates as you work: `in:inbox label:Waiting` drops a conversation when you archive it, and in a saved search for unread mail, a conversation you read stays in the list until you leave it, as it does in Unread. Edit a saved search in the search box with its results showing, rename it, choose whether it counts unread conversations, all of them or none, move it up or down, or delete it with Undo. The Saved searches section folds away from its header, like an account.
- **Actions for each email.** In a conversation, hover an email's header and its Reply, Reply all, Forward and ⋯ buttons fade in over its date, after a short wait. Its ⋯ menu (or a right-click on the header) can print, translate or show the original of that email alone. ⌘K lists the same actions for the email outlined with the arrow keys.
- **Mark, label or delete one email.** An email's ⋯ menu can also mark it and the emails after it unread, label that email alone, or move it to the Trash, and an email already in the Trash can go back to the Inbox. Deleting and labeling can be undone. In its conversation, a deleted email folds into a line that shows it again when clicked, as in Gmail; in the Trash, the emails that aren't deleted fold instead. Deleting the last email left outside the Trash moves the whole conversation there.
- **A card for each person.** Rest the pointer on a name on an email, or click one in Details, to copy their address, start a new message to them, or search their emails.
- **Images in the text.** A PNG, JPEG, GIF or WebP image dropped or pasted into a message now goes into its text instead of being attached: where it's dropped on the text, or at the cursor otherwise. A bar under a selected image offers Small, Best fit and Original size, as in Gmail, and a reopened draft keeps the images in its text.
- **Intel Macs.** The Mac app now runs on Intel Macs as well as Apple silicon, in one download.
- **Open-source licenses.** Settings → General has a new Open-source licenses row that lists the open-source packages built into the app, with each one's license. The app also includes their license notices in a file named THIRD-PARTY-NOTICES.txt.
- The shipment card now shows the store, the expected delivery day and an Ordered status. It recognizes Canada Post, Royal Mail, OnTrac and Australia Post, opens the email's own tracking link when the carrier isn't known, and gathers an account's emails about one package into one card.

### Reading

- In the light theme, an open email now sits on a white, slightly see-through card instead of gray, and the Window transparency slider changes how much shows through. A new setting, Settings → Viewing → Email colors, can show formatted emails in their original colors, and a sender you switch in the reader keeps that choice.
- Going to Settings and back while writing a reply no longer leaves the conversation scrolled far above the reply.

### Screen readers

- The conversation list now tells screen readers which conversation the arrow keys are on and where it sits in the list, and names each one in words: whether it's unread or starred, who wrote, the subject and the date.
- Screen readers now name each email as you move through a conversation with the arrow keys (its sender, date, and whether it's unread, a draft, or collapsed), and the reply you're writing.

### Search and sidebar

- Search matches words in quotes as a phrase and other words whole, lists conversations whose subject or people match before the rest, and shows a quoted search's quotes once in its heading.
- In the search box, Return or ↓ takes you to the results, Esc clears the search and then goes back to the list, and `/` selects the text so you can type a new search over it.
- Clearing the search box with its X no longer opens the list of recent searches.
- A label's ⋮ button now shows only while the pointer or the keyboard is on the label, so a selected label keeps its count in view.

### Conversations

- A conversation now opens scrolled to its first unread email even when its emails take a while to load, on a busy computer too, instead of at the top.
- Opening a conversation again after marking it unread with `u` now marks it read again, as the first opening did. With "after a few seconds", closing the conversation before then leaves it unread.
- The subject and the summary above a conversation can be selected with the mouse, to copy them.
- Reply, Reply all and Forward now use Gmail's arrows: one arrow for Reply, a double arrow for Reply all, and the arrow turned right for Forward, so they're easy to tell apart.
- When the computer was busy, ↑ in an open conversation could outline the first email without scrolling to it; the reader now scrolls there.
- With the reply outlined in a conversation, Enter or → now always goes back into its text, even when pressed right after an arrow key, before the reader has scrolled down to it.

### Writing and AI

- Minimizing the floating card with a message you're writing now shrinks it into its tab at the bottom of the window, and opening the tab grows it back, so you can see where it went.
- A draft reply opens, or is offered, in its conversation after Gmail has saved it again; a conversation says when it holds a draft that didn't open; and deleting a reopened draft no longer shows a false error.
- Replying to an email in the middle of a conversation, the writing assistant and its suggestions now answer that email instead of the newest one.
- The writing assistant now shows when it opens on a reply that's taller than the window, such as a reply to many people: the reply scrolls to its top instead of staying at its end.
- A draft from the writing assistant no longer puts your name, or the AI's own, on a line under "Thanks," when your signature follows.
- ChatGPT works again with Codex 0.173.0 and 0.175, which had paused it. Codex 0.173.0 had added a new switch (daemon_updates), which has now been reviewed.
- Settings → AI shows what AI apps asked for 10 requests at a time, with buttons to page back through the last 30 days.

### Changes to mail and Undo

- Changes to mail now reach Gmail one after another for each account, so a quick Mark as unread after opening a conversation is no longer overtaken by the mark-read, and one account no longer waits for another.
- When Gmail refuses some of the conversations in an action, the error now says how many, and Undo (for archive, Move to Inbox, Trash, Spam and labels) still puts back the ones that changed.
- When Gmail refuses a change to a conversation, a change made right after to another one no longer comes undone, and a conversation kept as read in Unread or in a saved search for unread mail now shows the change put back, or leaves once it is gone.
- Undo of a label change on conversations now changes only the emails that change touched: an email that already had an added label keeps it, and one that didn't have a removed label doesn't get it.
- The Undo button after an action shows its keyboard shortcut, and the shortcut no longer presses a toast's other buttons.
- In the Trash, a conversation with only some of its emails there no longer offers Move to Trash, which would have sent the rest of it to the Trash too. Move to Inbox on such a conversation no longer takes it out of the list for a moment. On a mix of conversations it keeps the picks on the ones that stay, and Undo no longer reopens a conversation the move left where it was.
- After you remove an account, Unread no longer keeps showing that account's mail you had read there.

### Keyboard, menus and Settings

- The arrow keys now move between the choices of a setting, in Settings and when setting up the app, and Space or Enter chooses; each group of choices is a single Tab stop.
- The label picker now moves with its button when the window is resized or the toolbar shifts, and stays inside the window, also when its list grows.
- On a Mac, the right-click menu no longer offers Translate selection for text selected in the app's own views, such as Show original or a summary card.
- The gray descriptions in Settings are darker in the light theme and a little brighter in the dark one, so they are easier to read.

### Japanese, Chinese and Korean

- Return and Esc while an input method converts text only confirm or cancel the conversion, and no longer send a Write with AI request, add or clear an address, or close the panel or message.
- Emails that Gmail hands over in UTF-8 under an older charset's label (such as Windows-31J) now show their text instead of garbled characters. Ones already downloaded with Chinese, Japanese or Korean text are downloaded again when next opened or in the background.

### Toybox and screensavers

- The fireflies screensaver spreads out over the screen again after its flies form the boat, instead of staying bunched in the middle, and on a big screen the boat now forms before they scatter.

### Fixes

- Copy works on Windows: sign-in codes, tracking numbers, an email's original, an address from a person's card and the AI apps setup line no longer show an error.
- A `mailto:` link opened in the moment the app starts now opens a new message, instead of waiting until another link arrives.
- The first start after updating is faster: the app checks its cached email much more quickly before the window shows.
- Closing the mail cache now releases its lock at once, even if a helper process the app started still has the lock file open.

### Security and privacy

- Saved searches are kept on this computer. When the app asks Gmail for older mail, Gmail gets the saved search's words, as it does for a typed search; Settings → Privacy says so.
- The quote in a reply or forward, and a saved draft opened again, now load remote images only when the email they reply to or forward would load them in the reader, and Load images there remembers the sender, as in the reader. The reader's image notice, and the new ones on quotes and drafts, now say why images are hidden. A reopened draft whose email isn't on this computer keeps its images hidden until you choose Show here.
- A sign-in code's Copy button now keeps the code out of Windows' clipboard history and marks it as sensitive for clipboard managers. Clipboard sync to your other devices is left on (on Windows, a code goes only when sync is automatic).
- The library the app uses to read JSON is updated with two security fixes for the way it reads untrusted input.

### Libraries

- The libraries that run the app's window and web view are updated to Tauri 2.13, and the ones the app uses for dates, reading email, AI apps and Windows to their latest versions.

## 0.5.0-beta.7

### Reading

- In the light theme, an open email now sits on a white, slightly see-through card instead of gray, and the Window transparency slider changes how much shows through. A new setting, Settings → Viewing → Email colors, can show formatted emails in their original colors, and a sender you switch in the reader keeps that choice.
- Going to Settings and back while writing a reply no longer leaves the conversation scrolled far above the reply.

### Search

- Search matches words in quotes as a phrase and other words whole, lists conversations whose subject or people match before the rest, and shows a quoted search's quotes once in its heading.

### AI

- ChatGPT works again with Codex 0.175, which had paused it.

## 0.5.0-beta.6

### Writing assistant

- Replying to an email in the middle of a conversation, the writing assistant and its suggestions now answer that email instead of the newest one.
- The writing assistant now shows when it opens on a reply that's taller than the window, such as a reply to many people: the reply scrolls to its top instead of staying at its end.
- A draft from the writing assistant no longer puts your name, or the AI's own, on a line under "Thanks," when your signature follows.

### Changes to mail and Undo

- Changes to mail now reach Gmail one after another for each account, so a quick Mark as unread after opening a conversation is no longer overtaken by the mark-read, and one account no longer waits for another.
- When Gmail refuses some of the conversations in an action, the error now says how many, and Undo (for archive, Move to Inbox, Trash, Spam and labels) still puts back the ones that changed.
- Undo of a label change on conversations now changes only the emails that change touched: an email that already had an added label keeps it, and one that didn't have a removed label doesn't get it.
- In the Trash, Move to Inbox on a conversation with only some of its emails deleted no longer takes it out of the list for a moment. On a mix of conversations it keeps the picks on the ones that stay, and Undo no longer reopens a conversation the move left where it was.

### Window and Settings

- Reply, Reply all and Forward now use Gmail's arrows: one arrow for Reply, a double arrow for Reply all, and the arrow turned right for Forward, so they're easy to tell apart.
- The label picker stays with its button when the toolbar shifts after a window resize, and stays inside the window when its list grows.
- The gray descriptions in Settings are darker in the light theme and a little brighter in the dark one, so they are easier to read.
- Esc now closes the Open-source licenses sheet while its search box has focus.

### Speed

- The first start after updating is faster: the app checks its cached email much more quickly before the window shows.

## 0.5.0-beta.5

### Conversations

- On a busy computer, a conversation whose emails take a while to show now still opens at its first unread email instead of at the top.
- When Gmail refuses a change to a conversation, a change made right after to another one no longer comes undone, and a conversation kept as read in Unread or in a saved search for unread mail now shows the change put back, or leaves once it is gone.
- In the Trash, a conversation with only some of its emails there no longer offers Move to Trash, which would have sent the rest of it to the Trash too.

### Japanese, Chinese and Korean

- Return and Esc while an input method converts text only confirm or cancel the conversion, and no longer send a Write with AI request, add or clear an address, or close the panel or message.
- Emails that Gmail hands over in UTF-8 under an older charset's label (such as Windows-31J) now show their text instead of garbled characters. Ones already downloaded with Chinese, Japanese or Korean text are downloaded again when next opened or in the background.

### Security and privacy

- The library the app uses to read JSON is updated with two security fixes for the way it reads untrusted input.

### Libraries

- The libraries that run the app's window and web view are updated to Tauri 2.13, and the ones the app uses for dates, reading email, AI apps and Windows to their latest versions.

## 0.5.0-beta.4

### Conversations

- An email's Reply, Reply all, Forward and ⋯ buttons now fade in over its date, after a short wait, instead of appearing at once.
- Opening a conversation again after marking it unread with `u` now marks it read again, as the first opening did. With "after a few seconds", closing the conversation before then leaves it unread.
- In the Trash, Reply and Forward now answer the deleted email shown, not another email of the conversation that's folded away there.
- An email shown from its folded line, moved back to the Inbox and deleted again now folds away again, instead of staying shown.

### Keyboard and menus

- The arrow keys now move between the choices of a setting, in Settings and when setting up the app, and Space or Enter chooses; each group of choices is a single Tab stop.
- The label picker now moves with its button when the window is resized, and stays inside the window.
- On a Mac, the right-click menu no longer offers Translate selection for text selected in the app's own views, such as Show original or a summary card.

### Fixes

- A `mailto:` link opened in the moment the app starts now opens a new message, instead of waiting until another link arrives.
- Closing the mail cache now releases its lock at once, even if a helper process the app started still has the lock file open.

### Security and privacy

- A sign-in code's Copy button now keeps the code out of Windows' clipboard history and marks it as sensitive for clipboard managers. Clipboard sync to your other devices is left on (on Windows, a code goes only when sync is automatic).

## 0.5.0-beta.3

### New

- **Actions for each email.** In a conversation, hover an email's header for Reply, Reply all and Forward, or open its ⋯ menu (or right-click the header) to print, translate or show the original of that email alone. ⌘K lists the same actions for the email outlined with the arrow keys.
- **Mark, label or delete one email.** An email's ⋯ menu can also mark it and the emails after it unread, label that email alone, or move it to the Trash, and an email already in the Trash can go back to the Inbox. Deleting and labeling can be undone. In its conversation, a deleted email folds into a line that shows it again when clicked, as in Gmail; in the Trash, the emails that aren't deleted fold instead. Deleting the last email left outside the Trash moves the whole conversation there.
- The shipment card now shows the store, the expected delivery day and an Ordered status. It recognizes Canada Post, Royal Mail, OnTrac and Australia Post, opens the email's own tracking link when the carrier isn't known, and gathers an account's emails about one package into one card.

### Search

- In the search box, Return or ↓ takes you to the results, Esc clears the search and then goes back to the list, and `/` selects the text so you can type a new search over it.

### Fixes

- Copy works on Windows: sign-in codes, tracking numbers, an email's original, an address from a person's card and the AI apps setup line no longer show an error.

### Security and privacy

- The quote in a reply or forward, and a saved draft opened again, now load remote images only when the email they reply to or forward would load them in the reader, and Load images there remembers the sender, as in the reader. The reader's image notice, and the new ones on quotes and drafts, now say why images are hidden. A reopened draft whose email isn't on this computer keeps its images hidden until you choose Show here.

## 0.5.0-beta.2

### New

- **Intel Macs.** The Mac app now runs on Intel Macs as well as Apple silicon, in one download.
- **A card for each person.** Rest the pointer on a name on an email, or click one in Details, to copy their address, start a new message to them, or search their emails.
- **Images in the text.** A PNG, JPEG, GIF or WebP image dropped or pasted into a message now goes into its text instead of being attached: where it's dropped on the text, or at the cursor otherwise. A bar under a selected image offers Small, Best fit and Original size, as in Gmail, and a reopened draft keeps the images in its text.
- The conversation list now tells screen readers which conversation the arrow keys are on and where it sits in the list, and names each one in words: whether it's unread or starred, who wrote, the subject and the date.
- The subject and the summary above a conversation can be selected with the mouse, to copy them.

### Search

- In a saved search for unread mail, a conversation you read stays in the list until you leave it, as it does in Unread. After you remove an account, Unread no longer keeps showing that account's mail you had read there.
- Clearing the search box with its X no longer opens the list of recent searches.

### AI

- ChatGPT works again with Codex 0.173.0, which had paused it with a new switch (daemon_updates) that has now been reviewed.

### Fixes

- A draft reply opens, or is offered, in its conversation after Gmail has saved it again; a conversation says when it holds a draft that didn't open; and deleting a reopened draft no longer shows a false error.
- When emails took a while to load, a conversation could open at the top; it now opens scrolled to its first unread email.
- When the computer was busy, ↑ in an open conversation could outline the first email without scrolling to it; the reader now scrolls there.
- The Undo button after an action shows its keyboard shortcut, and the shortcut no longer presses a toast's other buttons.

## 0.5.0-beta.1

### New

- Screen readers now name each email as you move through a conversation with the arrow keys (its sender, date, and whether it's unread, a draft, or collapsed), and the reply you're writing.

### Sidebar

- The Saved searches section folds away from its header, like an account, and the account and Gmail marks on saved searches line up from row to row.

### Writing

- Minimizing the floating card with a message you're writing now shrinks it into its tab at the bottom of the window, and opening the tab grows it back, so you can see where it went.

### Toybox and screensavers

- The fireflies screensaver spreads out over the screen again after its flies form the boat, instead of staying bunched in the middle, and on a big screen the boat now forms before they scatter.

## 0.5.0-beta.0

### New

- **Saved searches.** Save a search to keep it in the sidebar under Saved searches. One that uses only the common `in:`, `is:`, `label:` and `from:` searches opens at once, works offline, can show a count, and updates as you work: `in:inbox label:Waiting` drops a conversation when you archive it. Edit a saved search in the search box with its results showing, rename it, choose whether it counts unread conversations, all of them or none, move it up or down, or delete it with Undo.
- **Open-source licenses.** Settings → General has a new Open-source licenses row that lists the open-source packages built into the app, with each one's license. The app also includes their license notices in a file named THIRD-PARTY-NOTICES.txt.

### Sidebar

- A label's ⋮ button now shows only while the pointer or the keyboard is on the label, so a selected label keeps its count in view.

### Fixes

- With the reply outlined in a conversation, Enter or → now always goes back into its text, even when pressed right after an arrow key, before the reader has scrolled down to it.

### Security and privacy

- Saved searches are kept on this computer. When the app asks Gmail for older mail, Gmail gets the saved search's words, as it does for a typed search; Settings → Privacy says so.

## 0.4.0

### New

- **Templates.** Save emails you write often and start from them, from the Templates button while writing (⇧⌘T) or from ⌘K. A template can set From, the people it's to and the subject, and can have fields that you fill in each time it's used: text, a list of items, a date or a date and time in the format you choose (some formats leave out the year, and "Date" spells out the month), a choice, or a first name. A field left empty, in the subject or the message, stays highlighted, and Send asks about it. Make and edit them in Settings → Templates, or save what you're writing or an email you sent (from its menu) as one. They're kept on this computer, for all your accounts.
- **Inbox categories.** Gmail's inbox categories can show as tabs beside the Inbox's title, per account, from Settings → Viewing. With them on, the Inbox count shows Primary only, and so do the Dock badge and notifications while those are set to Inbox.
- **Shipment card.** An email about a package on its way shows a card at the top with what the email says of its status, carrier, item, tracking number and order number. "Track package" opens the carrier's own tracking page for the number, or Amazon's tracker for an Amazon order, and "View order" opens the store's page for the order.
- **Read a conversation with the keyboard.** Press → or Enter on an open conversation (or click it), then ↑ and ↓ move between its emails and the reply you're writing, → and ← open and close an email, → or Enter on the reply goes back into its text, and Esc or ← goes back to the list. Esc in a reply now steps out to the conversation first.
- A reply you're writing now stays at the bottom of the conversation as it grows, until you scroll up or click or press a key on an email above it. Scroll back down to the end and it stays there again.
- On the Mac, misspelled words are underlined as you type in a message's subject and text, in a template, in a signature or in a vacation reply.
- A long subject wraps onto more lines instead of scrolling sideways.
- When Send again's copy or a reopened draft ends with a signature Gmail marked, it shows under the message, as a new message's does.

### AI

- AI answers in the writing assistant and the summary card now appear a word at a time at an even pace, with an animated ✦ and sweeping placeholders while they're written. Insert and Replace rise in once a draft is finished.

### Windows

- Right-clicking the taskbar icon offers New message and the unified folders (Inbox, Unread, Starred, Drafts, Archive and All Mail).
- Settings says the theme follows Windows and no longer shows a notification button that only works on a Mac, and the button that shows a saved file says File Explorer instead of Finder.

### Fixes

- Emails that say they're in an older character set no longer show stray characters such as "Â" before a button or "Ã—" in place of "×". Emails already downloaded with them are downloaded again in the background or when opened, and show the fixed text once that download succeeds.
- On macOS, right-clicking an image or link in an email shows the app's menu again (Save Image, Copy Image, Open Link, Copy Link), Translate selection is back in the menu over text selected in an email, and right-click menus no longer offer Reload, which reloaded the whole app, or Open Frame in New Window over an email.
- Right after n or p in a conversation, the arrow keys, Space, Page Up and Page Down, Home and End now scroll the email instead of being pulled back, and so does the scroll wheel, unless the pointer is over an email's text.
- On a busy computer, a reply being written no longer ends up slightly out of place after the writing assistant above it opens or closes.
- In a narrow window, or with a larger system font, a setting's control moves below its description instead of covering it.
- Removing an account or deleting all data now says it can also sign those accounts out of the app on your other computers, and Windows no longer says "this Mac" in Settings or in its AI messages.

### Security and privacy

- The mail database on your computer is encrypted, with its key kept in your system keychain. A database from an earlier version is encrypted the first time this version starts with no other copy of the app open; quit any older copy before updating, as it can't read the encrypted database. If the keychain doesn't answer, the app waits for it with Try again and Quit; if the key is missing or doesn't match, the app starts a new cache and asks you to sign in again.
- Downloaded attachments and images are encrypted on your computer too, with a key derived from the mail database's key. The ones downloaded by an earlier version are deleted and downloaded again when needed. Opening an attachment in another app uses a copy that is deleted when the app quits or starts again (on Windows, a copy still open in another app is deleted at a later start). Settings → Privacy says so.
- An email deleted while it was opening, being replied to or loading its images can no longer have its text, attachments, invitation or Reply-To saved onto another account's email, or its draft linked to one.
- On Windows, attachments the app saves are marked as downloaded from the internet, as browsers mark their downloads, so Windows and apps such as Office can apply their protections for files from the internet.

## 0.4.0-beta.2

### New

- **Shipment card.** An email about a package on its way shows a card at the top with what the email gives of its status, carrier, item, tracking number and order number. "Track package" opens the carrier's own tracking page for the number, or Amazon's tracker for an Amazon order, and "View order" opens the store's page for the order.
- **A template from a sent email.** An email you sent can be saved as a template from its menu. When Send again's copy or a reopened draft ends with a signature Gmail marked, it shows under the message, as a new message's does, so a template saved from them leaves it out.
- A template's date can leave out the year ("Monday, January 11th", "January 11th", or with the time "Monday, January 11th at 9:00 PM"), and that is what a newly added date field starts with. The "Date" format spells out the month.
- On the Mac, misspelled words are underlined as you type in a message's subject and text, in a template, in a signature or in a vacation reply.

### Fixes

- Emails that say they're in an older character set no longer show stray characters such as "Â" before a button or "Ã—" in place of "×". Emails already downloaded with them are downloaded again in the background or when opened, and show the fixed text once that download succeeds.
- On macOS, right-clicking an image or link in an email shows the app's menu again (Save Image, Copy Image, Open Link, Copy Link), Translate selection is back in the menu over text selected in an email, and right-click menus no longer offer Reload, which reloaded the whole app, or Open Frame in New Window over an email.

## 0.4.0-beta.1

### New

- **Templates.** Save emails you write often and start from them, from the Templates button while writing (⇧⌘T) or from ⌘K. A template can set From, the people it's to and the subject, and can have fields that you fill in each time it's used: text, a list of items, a date or a date and time in the format you choose, a choice, or a first name. A field left empty, in the subject or the message, shows as a highlighted field, and Send asks about it. Make and edit them in Settings → Templates, or save what you're writing as one. They're kept on this computer, for all your accounts.
- **Inbox categories.** Gmail's inbox categories can show as tabs beside the Inbox's title, per account, from Settings → Viewing. With them on, the Inbox count shows Primary only, and so do the Dock badge and notifications while they're set to Inbox.
- A long subject wraps onto more lines instead of scrolling sideways.

### Windows

- Right-clicking the taskbar icon offers New message and the unified folders (Inbox, Unread, Starred, Drafts, Archive and All Mail).
- Settings says the theme follows Windows and no longer shows a notification button that only works on a Mac, and the button that shows a saved file says File Explorer instead of Finder.

### Fixes

- Right after n or p in a conversation, the arrow keys, Space, Page Up and Page Down, Home and End now scroll the email instead of being pulled back, and so does the wheel, except over an email's text.
- Holding ↑ or ↓ in an open conversation no longer sends the outline back to the email on screen when the computer is busy for a moment.
- In a narrow window, or with a larger system font, a setting's control moves below its description instead of covering it.
- Removing an account or deleting all data now says it can also sign those accounts out of the app on your other computers, and Windows no longer says "this Mac" in Settings or in its AI messages.

### Security and privacy

- The mail database on your computer is encrypted, with its key kept in your system keychain. A database from an earlier version is encrypted the first time this version starts with no other copy of the app open; quit any older copy before updating, as it can't read the encrypted database. If the keychain doesn't answer, the app waits for it with Try again and Quit; if the key is missing or doesn't match, the app starts a new cache and asks you to sign in again.
- Downloaded attachments and images are encrypted on your computer too, with a key derived from the mail database's key. The ones downloaded by an earlier version are deleted and downloaded again when needed. Opening an attachment in another app uses a copy that is deleted when the app quits or starts again (on Windows, a copy still open in another app is deleted at a later start).
- Settings → Privacy says that your mail cache, attachments and downloaded images are encrypted on your computer.
- An email deleted while it was opening, being replied to or loading its images can no longer have its text, attachments, invitation or Reply-To saved onto another account's email, or its draft linked to one.
- On Windows, attachments the app saves are marked as downloaded from the internet, as browsers mark their downloads, so Windows and apps such as Office can apply their protections for files from the internet.

## 0.4.0-beta.0

### New

- **Read a conversation with the keyboard.** Press → or Enter on an open conversation (or click it), then ↑ and ↓ move between its emails and the reply you're writing, → and ← open and close an email, → or Enter on the reply goes back into its text, and Esc or ← goes back to the list. Esc in a reply now steps out to the conversation first.
- A reply you're writing now stays at the bottom of the conversation as it grows, until you scroll up or click or press a key on an email above it. Scroll back down to the end and it stays there again.

### AI

- AI answers in the writing assistant and the summary card now appear a word at a time at an even pace, with an animated ✦ and sweeping placeholders while they're written. Insert and Replace rise in once a draft is finished.

### Fixes

- On a busy computer, a reply being written no longer ends up slightly out of place after the writing assistant above it opens or closes.

## 0.3.1

### Toybox and screensavers

- Settings → Toybox now says that the system's reduce motion setting keeps the toys and the screensaver mostly still, and whether it is on.

### Fixes

- One Esc in a reply's text now does what two did: it leaves the text and takes Esc's next step, usually back to the list or hiding the reader. The reply stays with its conversation.
- The one-line AI summaries in the conversation list are asked for with new instructions that give the model no example line to copy, and field labels like "Status:" and most codes, dates and numbers the conversation doesn't contain are taken out of them. They say something was confirmed, booked, paid or approved only when the conversation uses that word. Saved one-line summaries are deleted once by this update and written again as you scroll.
- On a Mac, tooltips now show when the app is assigned to one desktop and its window is on another.
- In a narrow window, Esc puts away the floating sidebar even when the pointer rests where it slid in.
- A swiped conversation's button no longer flickers back onto the row as it comes apart: it springs away from the row and settles.

### Security and privacy

- The app's database library and its built-in copy of SQLite are updated, with fixes for memory-safety bugs, along with smaller updates to the window framework and the connection used by AI apps.
- A library the app's window framework uses is updated with a security fix for the way it encrypts cookies.
- The library that reads web addresses is updated with a security fix for a crash on deeply nested `blob:` addresses. It also writes a `^` in a link's path as `%5E`, as browsers do, so such a link shows and opens in that form.

## 0.3.1-beta.2

### Toybox and screensavers

- Settings → Toybox now says that the system's reduce motion setting keeps the toys and the screensaver mostly still, and whether it is on.

### Security and privacy

- The app's database library and its built-in copy of SQLite are updated, with fixes for memory-safety bugs, along with smaller updates to the window framework and the connection used by AI apps.
- A library the app's window framework uses is updated with a security fix for the way it encrypts cookies.

## 0.3.1-beta.1

### Fixes

- One Esc in a reply's text now does what two did: it leaves the text and takes Esc's next step, usually back to the list or hiding the reader. The reply stays with its conversation.
- On a Mac, tooltips now show when the app is assigned to one desktop and its window is on another.
- In a narrow window, Esc puts away the floating sidebar even when the pointer rests where it slid in.
- The one-line AI summaries in the conversation list say something was confirmed, booked, paid or approved only when the email uses that word. Saved one-line summaries are deleted once by this update and written again as you scroll.

## 0.3.1-beta.0

### Fixes

- One-line AI summaries in the conversation list are asked for with new instructions that give the model no example line to copy, and field labels like "Status:" and most codes, dates and numbers the email doesn't contain are taken out of them. This update deletes the saved one-line summaries once, and they are written again as you scroll.
- A swiped conversation's button no longer flickers back onto the row as it comes apart: it springs away from the row and settles.

### Security and privacy

- The library that reads web addresses is updated with a security fix for a crash on deeply nested `blob:` addresses. It also writes a `^` in a link's path as `%5E`, as browsers do, so such a link shows and opens in that form.

## 0.3.0

### New

- **Print a conversation.** Print… (⌘P, or Ctrl+P on Windows) in the File menu, the command palette and the toolbar's More menu prints every email in it on white, with who sent it, to whom and when.
- **Label colors and visibility.** Each label in the sidebar has a ⋮ button for choosing its color, whether it shows in the sidebar and whether it shows on conversations, saved to Gmail. Conversations in the list show their labels after the subject, in colors that stay readable.
- **Send again.** Send again… (⇧⌘D) opens an email you sent as a new message, with the same recipients, subject, text and files, and its Bcc when Gmail can be asked for it, ready to change and send.
- **Outside recipients.** On a Google Workspace account, people outside your organization are marked while you write, with a note above the message, as Gmail does. Settings → Accounts can turn it off for each such account.
- **What notifications show.** Settings → Notifications can make new-mail notifications show everything (the default), only the sender, or just "New email".
- **Remove a suggested address.** Take an address out of the To, Cc and Bcc suggestions with the × beside it or Shift+Delete, and bring it back from Settings → Composing.
- **Links without tracking codes.** Known tracking codes (such as `utm_source` and ad click IDs) come off links in emails before they open in your browser.
- **What's new.** The notice that offers an update has a What's new button, which opens that version's release notes in your browser.

### Window and toolbar

- The window can be made much narrower and shorter: the sidebar folds away first, then the conversation list and the open conversation take turns, and toolbar buttons that don't fit move into the More menu. The search box no longer runs into the toolbar's buttons.
- Icons closer to Gmail's: Spam is a warning sign instead of a shield, Archive and Move to Inbox show where mail goes, Mark as read and Mark as unread show an open or closed envelope, All Mail is a stack of envelopes, and Important is Gmail's marker.
- A little motion: starring spins the star, Archive and Move to Inbox and the open and closed envelopes cross-fade when they change, and toolbar buttons fade in and out as the window's width moves them into the More menu.

### Toybox and screensavers

- Every screensaver and toy can be drawn in chunky pixel art or in ASCII art (Settings → Toybox → Style).
- Settings → Toybox is reworked: each card's switch sits beside its choices, and the style and every screensaver show a small picture of themselves.
- A new screensaver, Code rain: columns of falling characters, with the pointer as a flashlight. The envelope flock is now Flock, a murmuration of birds with depth.
- Screensavers that changed:
  - Fireworks has a new shell, a weeping willow whose sparks sink slowly toward the ground.
  - The starfield has streaking stars and an occasional warp.
  - Jellyfish are big and glowing, with tentacles that trail and ripple.
  - Koi are larger, with fins and tails that ripple, and swim more calmly.
  - Fireflies are fewer and calmer, over swaying grass.
- Toys that changed:
  - The glow is now one of the toys in Settings → Toybox → Something to play with, instead of a switch of its own. It's still the default, and an earlier choice carries over. It follows the pointer on a spring: it glides to the pointer, keeps pace as you move and settles where you stop. In ASCII art it thins out around the icon and words so they still read.
  - The pond is drawn in your accent color, and the pointer stirs its water faintly as it moves; a click still drops a stone.
  - The sky is redrawn: mountains and fields under a sky that follows the time of day, without the rounded fade at the edges, and the text over it turns light at dusk.
  - Popping bubble wrap sets off confetti and makes nearby bubbles wobble, and after the last pop a fresh sheet inflates.
  - When a list empties, the glow or toy behind it fades in instead of appearing all at once.
- Screensavers, and the pond's water, now reach the top of the list, under its title, without a hard edge below it, and the title stays readable under the glow. Resizing the window no longer restarts the sky, the pond, the jellyfish or the starfield, the sandscape keeps its sand, and screensavers no longer flash while the window is resized.

### Fixes

- A file dropped on a reply's signature or quoted text attaches to the reply, and a dropped file no longer opens in place of the app.
- A long unbroken line in a reply, such as a row of "=" or a long link, now wraps instead of pushing the conversation sideways.
- Opening a view that had no mail but has some now shows the mail, without a flash of the empty view first.
- A reply you open no longer stays partly below the reader when its scroll into view is cut short.
- Clicking into the message, signature or vacation box puts the cursor where you clicked, even when the app is busy at that moment.
- A sign-in code is found in emails whose subject reads `Use <code> to …` followed by an account action, such as Google's recovery-email check (`Use 123456 to set up recovery email`).
- An email whose subject has certain letters, such as the Turkish capital İ, no longer crashes sign-in code detection.
- In first-launch setup, Use a different file goes straight to giving the new credentials file, instead of back to the start of the Google Cloud steps, and you can keep the current file instead.
- On the Mac, the app opens again after an update as the app in the Dock, without a second Dock icon. This takes effect from the update after this one, because the version being replaced does the restart.

### Security and privacy

- An email's images no longer load from an address on your own computer or local network (a router, a printer, a local server), and images downloaded as mail arrives aren't fetched from such an address either.
- Images downloaded as mail arrives are always fetched over HTTPS, even when an image server redirects to a plain HTTP address.
- On macOS, the app's folders, mail database and saved Google client file can be opened only by your user account, including ones made by earlier versions. On Windows, the saved Google client file is protected the same way.
- On Windows, the connection AI apps use to reach the app admits only your user account.
- The working folder the AI helpers run in is always removed afterwards, even when a request fails or times out, and on macOS it is readable only by you. Codex's check of its own settings runs in a private folder of its own instead of the shared temporary folder.
- The Windows app is built with Control Flow Guard, a Windows protection that checks where the program's indirect calls go.
- On macOS, a component the app uses to talk to the system is updated to fix a known memory-safety problem.
- Release builds leave out the program's internal symbol names, which makes the app a little smaller.

### Releases

- Each release includes a software bill of materials listing every library the app is built from, with its license, and each download comes with its own, listing only what that platform's build contains.
- Each release also carries its build provenance as files, which say where and how it was built.

## 0.3.0-beta.7

### Fixes

- A file dropped on a reply's signature or quoted text attaches to the reply, and a dropped file no longer opens in place of the app.
- A long unbroken line in a reply, such as a row of "=" or a long link, now wraps instead of pushing the conversation sideways.

## 0.3.0-beta.6

### Toybox and screensavers

- When a list empties, the glow or toy behind it fades in instead of appearing all at once.
- The text over the Sky toy no longer flickers between light and dark when you switch between empty views or when a screensaver starts or ends, and the words stay readable when they change while a screensaver plays.

### Fixes

- Opening a view that had no mail but has some now shows the mail, without a flash of the empty view first.

## 0.3.0-beta.5

### Fixes

- On the Mac, the app opens again after an update as the app in the Dock, without a second Dock icon. Updating to this version still shows the extra icon once, because the version being replaced does the restart; the fix shows from the next update.

## 0.3.0-beta.4

### Fixes

- A sign-in code is found in emails whose subject reads `Use <code> to …` followed by an account action, such as Google's recovery-email check (`Use 123456 to set up recovery email`).
- An email whose subject has certain letters, such as the Turkish capital İ, no longer crashes sign-in code detection.

## 0.3.0-beta.3

### Fixes

- Send again copies the first email you sent in a conversation, not a later reply or forward of yours.
- In first-launch setup, Use a different file goes straight to giving the new credentials file, instead of back to the start of the Google Cloud steps, and you can keep the current file instead.

## 0.3.0-beta.2

### New

- **Send again.** Send again… (⇧⌘D) opens an email you sent as a new message, with the same recipients, subject, text and files, and its Bcc when Gmail can be asked for it, ready to change and send.
- **Outside recipients.** On a Google Workspace account, people outside your organization are marked while you write, with a note above the message, as Gmail does. Settings → Accounts can turn it off for each such account.
- **What's new.** The notice that offers an update has a What's new button, which opens that version's release notes in your browser.

## 0.3.0-beta.1

### Fixes

- Clicking into the message, signature or vacation box puts the cursor where you clicked, even when the app is busy at that moment.

### Dates and times

- Dates and time zones, such as an invitation's time, now come from a maintained library; they read the same as before.

### Releases

- Each download now comes with its own software bill of materials, listing only what that platform's build contains.

## 0.3.0-beta.0

### New

- **Print a conversation.** Print… (⌘P, or Ctrl+P on Windows) in the File menu, the command palette and the toolbar's More menu prints every email in it on white, with who sent it, to whom and when.
- **Label colors and visibility.** Each label in the sidebar has a ⋮ button for choosing its color, whether it shows in the sidebar and whether it shows on conversations, saved to Gmail. Conversations in the list show their labels after the subject, in colors that stay readable.
- **What notifications show.** Settings → Notifications can make new-mail notifications show everything (the default), only the sender, or just "New email".
- **Remove a suggested address.** Take an address out of the To, Cc and Bcc suggestions with the × beside it or Shift+Delete, and bring it back from Settings → Composing.
- **Links without tracking codes.** Known tracking codes (such as `utm_source` and ad click IDs) come off links in emails before they open in your browser.

### Window and toolbar

- The window can be made much narrower and shorter: the sidebar folds away first, then the conversation list and the open conversation take turns, and toolbar buttons that don't fit move into the More menu. The search box no longer runs into the toolbar's buttons.
- Icons closer to Gmail's: Spam is a warning sign instead of a shield, Archive and Move to Inbox show where mail goes, Mark as read and Mark as unread show an open or closed envelope, All Mail is a stack of envelopes, and Important is Gmail's marker.
- A little motion: starring spins the star, Archive and Move to Inbox and the open and closed envelopes cross-fade when they change, and toolbar buttons fade in and out as the window's width moves them into the More menu.

### Toybox and screensavers

- Every screensaver and toy can be drawn in chunky pixel art or in ASCII art (Settings → Toybox → Style).
- Settings → Toybox is reworked: each card's switch sits beside its choices, and the style and every screensaver show a small picture of themselves.
- A new screensaver, Code rain: columns of falling characters, with the pointer as a flashlight. The envelope flock is now Flock, a murmuration of birds with depth.
- Screensavers that changed:
  - Fireworks has a new shell, a weeping willow whose sparks sink slowly toward the ground.
  - The starfield has streaking stars and an occasional warp.
  - Jellyfish are big and glowing, with tentacles that trail and ripple.
  - Koi are larger, with fins and tails that ripple, and swim more calmly.
  - Fireflies are fewer and calmer, over swaying grass.
- Toys that changed:
  - The glow is now one of the toys in Settings → Toybox → Something to play with, instead of a switch of its own. It's still the default, and an earlier choice carries over. It follows the pointer on a spring: it glides to the pointer, keeps pace as you move and settles where you stop. In ASCII art it thins out around the icon and words so they still read.
  - The pond is drawn in your accent color, and the pointer stirs its water faintly as it moves; a click still drops a stone.
  - The sky is redrawn: mountains and fields under a sky that follows the time of day, without the rounded fade at the edges, and the text over it turns light at dusk.
  - Popping bubble wrap sets off confetti and makes nearby bubbles wobble, and after the last pop a fresh sheet inflates.
- Screensavers, and the pond's water, now reach the top of the list, under its title, without a hard edge below it, and the title stays readable under the glow. Resizing the window no longer restarts the sky, the pond, the jellyfish or the starfield, the sandscape keeps its sand, and screensavers no longer flash while the window is resized.

### Fixes

- A reply you open no longer stays partly below the reader when its scroll into view is cut short.

### Security and privacy

- An email's images no longer load from an address on your own computer or local network (a router, a printer, a local server), and images downloaded as mail arrives aren't fetched from such an address either.
- Images downloaded as mail arrives are always fetched over HTTPS, even when an image server redirects to a plain HTTP address.
- On macOS, the app's folders, mail database and saved Google client file can be opened only by your user account, including ones made by earlier versions. On Windows, the saved Google client file is protected the same way.
- On Windows, the connection AI apps use to reach the app admits only your user account.
- The working folder the AI helpers run in is always removed afterwards, even when a request fails or times out, and on macOS it is readable only by you. Codex's check of its own settings runs in a private folder of its own instead of the shared temporary folder.
- The Windows app is built with Control Flow Guard, a Windows protection that checks where the program's indirect calls go.
- On macOS, a component the app uses to talk to the system is updated to fix a known memory-safety problem.
- Release builds leave out the program's internal symbol names, which makes the app a little smaller.

### Releases

- Each release includes a software bill of materials listing every library the app is built from, with its license.
- Each release also carries its build provenance as files, which say where and how it was built.

## 0.2.1

### Patch Changes

- The library that cleans emails is updated with a security fix for math and drawing (SVG) markup. The app already removed that markup from emails, so nothing looks different.

- With the preview collapsed, archiving or deleting a conversation selects the next one without opening the preview again.

- Meeting invitations from Outlook now show their time in your own time zone, with the end time, like other invitations.

- In a narrow window, the line you're typing in a reply no longer ends up hidden under the formatting and Send bar.

- Clicking the folder you're already in no longer closes the preview and clears the selection; during a search it clears the search, as the search box's clear button does.

- While you write a reply, the AI summary above the conversation no longer blinks each time the reply is saved, which moved the reply and put a click's cursor on the wrong line.

- Moving a conversation to Trash now takes it out of the Inbox at once, and restoring it puts it in All Mail, as Gmail does, instead of briefly showing it in the Inbox again. Move to Inbox on a conversation in Trash now takes it out of the Trash too, and Undo puts it back. Swiping left in Trash now does the same.

- A draft in Trash now opens in the composer, as in Gmail, instead of saying it's no longer in Gmail.

- In a search that includes Spam and Trash, moving a conversation to Trash or Spam, restoring it, or undoing either now keeps it in the results and leaves the preview as it was.

- In the Unread view, a conversation you open stays in the list, shown as read, until you leave the view, instead of disappearing as soon as you open it.

## 0.2.1-beta.0

### Patch Changes

- With the preview collapsed, archiving or deleting a conversation selects the next one without opening the preview again.

- Meeting invitations from Outlook now show their time in your own time zone, with the end time, like other invitations.

- In a narrow window, the line you're typing in a reply no longer ends up hidden under the formatting and Send bar.

- Clicking the folder you're already in no longer closes the preview and clears the selection; during a search it clears the search, as the search box's clear button does.

- While you write a reply, the AI summary above the conversation no longer blinks each time the reply is saved, which moved the reply and put a click's cursor on the wrong line.

- Moving a conversation to Trash now takes it out of the Inbox at once, and restoring it puts it in All Mail, as Gmail does, instead of briefly showing it in the Inbox again. Move to Inbox on a conversation in Trash now takes it out of the Trash too, and Undo puts it back. Swiping left in Trash now does the same.

- A draft in Trash now opens in the composer, as in Gmail, instead of saying it's no longer in Gmail.

- In a search that includes Spam and Trash, moving a conversation to Trash or Spam, restoring it, or undoing either now keeps it in the results and leaves the preview as it was.

- In the Unread view, a conversation you open stays in the list, shown as read, until you leave the view, instead of disappearing as soon as you open it.

## 0.2.0

### Minor Changes

- Settings → Accounts can now delete all the app's data: every account, its mail and downloaded files, summaries and settings, so it starts over as on a first launch.

- Settings → AI has a switch, "Keep saved summaries". Turn it off and summaries are forgotten when the app quits instead of staying saved until they are written again or cleared.

- Removing an account now also ends its sign-in at Google and deletes the images downloaded for its mail.

- Settings has a new Privacy page that lists everything that leaves your computer (Google, image hosts, update checks, Claude or ChatGPT, AI apps) with its current setting and a button to the place where you change it.

- An open email has a Details button that shows everyone it was sent to, in full, so a long list of recipients can be read without widening the window.

- Settings → About has an update channel: Stable, as before, or Beta, which also offers test versions before they are released to everyone.

- Settings → AI now reminds you, under Summaries and under Writing, that Claude or ChatGPT may use what it receives to train its models, and recommends turning that off in its privacy settings.

### Patch Changes

- New sign-ins now ask Google for calendar access only to calendars you own, which is all that answering invitations needs, and accounts already signed in don't have to sign in again.

- A conversation's summary should be less likely to start with words copied from the app's own instructions, such as a made-up reply or a "Newest message" label.

- An email that is a sign-in code now gets the list line "Sign-in code" instead of a summary that could say it was already verified, summaries no longer say a code was already used, and long tracking links are left out of what summaries read.

- Email backgrounds and styles are cleaned more strictly: image addresses with unsafe schemes, and ones pointing at the app's own link handler, are now removed. None of them could load before either, so nothing looks different.

- Quotes in emails no longer keep their hidden source address, which nothing used; nothing looks different.

- A click anywhere under a new message's text now puts the cursor in the message.

- A new reply no longer stops being kept in view because of its own scrolling.

- A sign-in code is now found in more emails: one that stands alone with only "this code expires" wording nearby, even behind a very long link.

- A changed Google profile picture or name now updates in the app by itself, without signing in again.

- Updated the library behind the connection for AI apps to its latest version, which fixes a memory-use flaw in a part this app does not use.

- A readability pass on the app's own text, so labels and messages read consistently.

- A sign-in code that Gmail's short preview cuts off now also shows on the conversation's row and in the new-mail banner, once the email's text has been downloaded.

- Removing your last account now leaves you in Settings → Accounts, ready to add another, instead of starting the welcome screens again.

- The "Remove account" setting now says that it also asks Google to end the account's sign-in.

- A new reply no longer ends a few pixels below the bottom of the reader on a slower computer.

- A reply opened with Reply with AI on a slow computer no longer stops part way below the bottom of the reader.

- A click anywhere in the signature editor's box now puts the cursor in the signature.

- Choosing Claude or ChatGPT to summarize a conversation now starts the summary as a Summarize button, so nothing is sent until you press it. You can still choose Automatically.

- A conversation moved to Spam or Trash while its automatic summary is being prepared is now checked again before anything is sent to an AI provider.

- Settings → Privacy now says how much of the downloaded images is kept and what happens beyond that.

- A sideways swipe on the trackpad no longer drags the whole window sideways, for example after archiving the last email by swipe.

- Saving an attachment, an image or an email's original now copes with unusual names: very long ones, ones Windows reserves, and ones with hidden text-direction characters that could disguise a file's type.

- Images in emails now show at the size the sender chose, such as a logo set by its height, instead of at their full size, so they look as they do in Gmail.

- A click anywhere in the vacation reply's message box now puts the cursor in the message.

- Turning the vacation reply off or on again no longer erases the text of its message.

## 0.2.0-beta.2

### Patch Changes

- A click anywhere under a new message's text now puts the cursor in the message.

- A new reply no longer stops being kept in view because of its own scrolling.

- The "Remove account" setting now says that it also asks Google to end the account's sign-in.

- A new reply no longer ends a few pixels below the bottom of the reader on a slower computer.

- A reply opened with Reply with AI on a slow computer no longer stops part way below the bottom of the reader.

- A click anywhere in the signature editor's box now puts the cursor in the signature.

- A conversation moved to Spam or Trash while its automatic summary is being prepared is now checked again before anything is sent to an AI provider.

- A click anywhere in the vacation reply's message box now puts the cursor in the message.

- Turning the vacation reply off or on again no longer erases the text of its message.

## 0.2.0-beta.1

### Minor Changes

- Settings → AI has a switch, "Keep saved summaries". Turn it off and summaries are forgotten when the app quits instead of staying saved until they are written again or cleared.

- Settings has a new Privacy page that lists everything that leaves your computer (Google, image hosts, update checks, Claude or ChatGPT, AI apps) with its current setting and a button to the place where you change it.

### Patch Changes

- An email that is a sign-in code now gets the list line "Sign-in code" instead of a summary that could say it was already verified, summaries no longer say a code was already used, and long tracking links are left out of what summaries read.

- A sign-in code that Gmail's short preview cuts off now also shows on the conversation's row and in the new-mail banner, once the email's text has been downloaded.

- Choosing Claude or ChatGPT to summarize a conversation now starts the summary as a Summarize button, so nothing is sent until you press it. You can still choose Automatically.

- Settings → Privacy now says how much of the downloaded images is kept and what happens beyond that.

## 0.2.0-beta.0

### Minor Changes

- Settings → Accounts can now delete all the app's data: every account, its mail and downloaded files, summaries and settings, so it starts over as on a first launch.

- Removing an account now also ends its sign-in at Google and deletes the images downloaded for its mail.

- An open email has a Details button that shows everyone it was sent to, in full, so a long list of recipients can be read without widening the window.

- Settings → About has an update channel: Stable, as before, or Beta, which also offers test versions before they are released to everyone.

- Settings → AI now reminds you, under Summaries and under Writing, that Claude or ChatGPT may use what it receives to train its models, and recommends turning that off in its privacy settings.

### Patch Changes

- A conversation's summary should be less likely to start with words copied from the app's own instructions, such as a made-up reply or a "Newest message" label.

- Email backgrounds and styles are cleaned more strictly: image addresses with unsafe schemes, and ones pointing at the app's own link handler, are now removed. None of them could load before either, so nothing looks different.

- Quotes in emails no longer keep their hidden source address, which nothing used; nothing looks different.

- A sign-in code is now found in more emails: one that stands alone with only "this code expires" wording nearby, even behind a very long link.

- A changed Google profile picture or name now updates in the app by itself, without signing in again.

- Updated the library behind the connection for AI apps to its latest version, which fixes a memory-use flaw in a part this app does not use.

- A readability pass on the app's own text, so labels and messages read consistently.

- Removing your last account now leaves you in Settings → Accounts, ready to add another, instead of starting the welcome screens again.

- A sideways swipe on the trackpad no longer drags the whole window sideways, for example after archiving the last email by swipe.

- Saving an attachment, an image or an email's original now copes with unusual names: very long ones, ones Windows reserves, and ones with hidden text-direction characters that could disguise a file's type.

- Images in emails now show at the size the sender chose, such as a logo set by its height, instead of at their full size, so they look as they do in Gmail.

## 0.1.0

### Minor Changes

- One inbox for all your Gmail accounts, each with its own colour, and threads never merge across accounts.

- Keyboard shortcuts that follow Gmail's, and a command palette.

- Instant search across every account, with Gmail's own search merged in.

- Mail is cleaned and shown in a sandbox with no scripts, and known tracking pixels are removed.

- Filters, signatures, a vacation reply, undo send, sign-in code pills, and Yes, Maybe and No replies to meeting invitations.

- Optional AI for summaries, writing help, reply ideas and translation, through Apple Intelligence or your own Claude or ChatGPT subscription.

- Optional access for AI apps to search and read mail and save drafts. It never sends, and it is off until you turn it on.

- The app checks for updates and installs one when you choose to.

## 0.0.2

A second test release, to try an update from 0.0.1. Nothing in it is meant for use yet.

## 0.0.1

A test release, to try the build, signing and publishing steps. Nothing in it is meant for use yet.
