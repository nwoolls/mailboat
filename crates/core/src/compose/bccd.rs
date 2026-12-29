//! Whether the person got an email as a Bcc, for the warning on Reply all:
//! replying to everyone would tell them so.

use crate::compose::identities::Identity;
use crate::model::{AccountId, Address};
use crate::unsubscribe::ListHeaders;

/// Gmail takes these with any dots in the name.
const GMAIL_DOMAINS: &[&str] = &["gmail.com", "googlemail.com"];

pub(super) fn at_gmail(email: &str) -> bool {
    let email = email.trim().to_lowercase();
    email
        .rsplit_once('@')
        .is_some_and(|(_, domain)| GMAIL_DOMAINS.contains(&domain))
}

/// The mailbox an address reaches: no `+tag`, and no dots at Gmail.
pub(super) fn mailbox(email: &str) -> String {
    let email = email.trim().to_lowercase();
    let Some((name, domain)) = email.rsplit_once('@') else {
        return email;
    };
    let name = name.split_once('+').map_or(name, |(name, _)| name);
    if GMAIL_DOMAINS.contains(&domain) {
        format!("{}@gmail.com", name.replace('.', ""))
    } else {
        format!("{name}@{domain}")
    }
}

/// Neither To nor Cc names the person: one of the account's addresses, or
/// one of their accounts' main ones (`mains`: from the accounts, since an
/// identity with its own mail server is never marked as main). Mail from a list names only the
/// list, so it never counts; nor does mail whose list headers aren't known
/// (synced before the app asked for them), nor the person's own mail.
pub(super) fn was_bccd(
    account: AccountId,
    identities: &[Identity],
    mains: &[String],
    from: &Address,
    named: &[&[Address]],
    list: Option<&ListHeaders>,
) -> bool {
    if list.is_none_or(ListHeaders::is_from_list) {
        return false;
    }
    let mine: Vec<String> = identities
        .iter()
        .filter(|i| i.account_id == account)
        .map(|i| &i.email)
        .chain(mains)
        .map(|email| mailbox(email))
        .collect();
    let is_me = |a: &Address| mine.contains(&mailbox(&a.email));
    !is_me(from) && !named.iter().copied().flatten().any(is_me)
}

#[cfg(test)]
mod tests {
    use super::*;

    const ME: AccountId = AccountId(1);
    const OTHER: AccountId = AccountId(2);

    fn identity(account_id: AccountId, email: &str, is_primary: bool) -> Identity {
        Identity {
            account_id,
            email: email.into(),
            name: None,
            is_primary,
            is_default: is_primary,
            signature: None,
            smtp: false,
        }
    }

    fn mine() -> Vec<Identity> {
        vec![
            identity(ME, "alex@x.example", true),
            identity(ME, "studio@x.example", false),
            // Not marked as main: it's sent through its own mail server.
            identity(OTHER, "alex.rivera@gmail.com", false), // privacy-ok: made up, Gmail's dots
            identity(OTHER, "team@y.example", false),
        ]
    }

    fn a(email: &str) -> Address {
        Address {
            name: None,
            email: email.into(),
        }
    }

    fn check(from: &str, to: &[&str], cc: &[&str], list: Option<&ListHeaders>) -> bool {
        let people = |l: &[&str]| l.iter().map(|e| a(e)).collect::<Vec<_>>();
        let mains = ["alex@x.example", "alex.rivera@gmail.com"].map(String::from); // privacy-ok: made up, Gmail's dots
        was_bccd(
            ME,
            &mine(),
            &mains,
            &a(from),
            &[&people(to), &people(cc)],
            list,
        )
    }

    #[test]
    fn only_when_no_address_of_yours_is_named() {
        let own = ListHeaders::default();
        let from = "maya@z.example";
        assert!(check(from, &["jordan@z.example"], &[], Some(&own)));
        assert!(check(from, &[], &[], Some(&own)));
        for named in [
            "Alex@X.example",
            "studio@x.example",
            "alex+news@x.example",
            "alexrivera@googlemail.com", // privacy-ok: made up, Gmail's dots
        ] {
            assert!(!check(from, &[named], &[], Some(&own)), "To {named}");
            assert!(!check(from, &["jordan@z.example"], &[named], Some(&own)));
        }
        // Another account's alias may be someone else's too.
        assert!(check(from, &["team@y.example"], &[], Some(&own)));
        // Dots matter elsewhere.
        assert!(check(from, &["al.ex@x.example"], &[], Some(&own)));
    }

    #[test]
    fn never_for_a_list_unknown_headers_or_your_own_mail() {
        let to = ["jordan@z.example"];
        let list = ListHeaders {
            automatic: true,
            ..Default::default()
        };
        assert!(!check("maya@z.example", &to, &[], Some(&list)));
        assert!(!check("maya@z.example", &to, &[], None));
        assert!(!check(
            "studio@x.example",
            &to,
            &[],
            Some(&ListHeaders::default())
        ));
    }
}
