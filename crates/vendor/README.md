# Patched crates

Copies of crates.io releases with a fix that isn't released yet, used through `[patch.crates-io]` in
the root `Cargo.toml`. The changes are marked with `// Mudrix:`.

## matrix-sdk-indexeddb 0.20.1

In an encrypted store, the state that came with an invite was never deleted after joining: it was
looked up with the key of another table. The state store prefers that state, so in the web app a room
joined by invite kept its members, permissions and name from the time of the invite, and your own
entry was missing from the member list.

When updating `matrix-sdk`, check `save_changes` in `src/state_store/mod.rs` upstream. If it uses the
key of `STRIPPED_ROOM_STATE` to delete from that table, remove this copy and the patch entry;
otherwise copy the new release here and apply the two changes again.
