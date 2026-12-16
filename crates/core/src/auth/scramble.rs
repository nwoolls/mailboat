//! Scrambles the paid client's ID and secret for official builds, and
//! unscrambles them at run time. Shared by `build.rs` (through `#[path]`)
//! and `auth::paid`, so the two can't drift apart.
//!
//! This is obfuscation, not encryption: the key is in the same binary. It
//! keeps the values from showing up as plain strings (`strings`, a hex
//! editor, a search of the file) and makes pulling them out take some
//! work. Rotating the secret (`docs/PAID.md`) is the real backstop.

/// The key stream: splitmix64, seeded per build. Each value gets its own
/// `label`, so the ID and the secret never share a stream.
fn stream(seed: u64, label: u64) -> impl Iterator<Item = u8> {
    let mut state = seed ^ label.wrapping_mul(0x9E37_79B9_7F4A_7C15);
    std::iter::from_fn(move || {
        state = state.wrapping_add(0x9E37_79B9_7F4A_7C15);
        let mut z = state;
        z = (z ^ (z >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
        Some((z ^ (z >> 31)).to_le_bytes())
    })
    .flatten()
}

/// The seed is stored as two halves that are combined only here, so it
/// isn't one constant either.
pub fn seed(parts: [u64; 2]) -> u64 {
    parts[0] ^ parts[1].rotate_left(29)
}

/// Scrambling and unscrambling are the same operation.
pub fn apply(bytes: &[u8], seed: u64, label: u64) -> Vec<u8> {
    bytes
        .iter()
        .zip(stream(seed, label))
        .map(|(b, k)| b ^ k)
        .collect()
}

/// Labels that keep the ID's and the secret's key streams apart. They are
/// not secret: the per-build seed is what varies.
pub const ID_STREAM: u64 = 0x6964;
pub const SECRET_STREAM: u64 = 0x7365_6372_6574;
