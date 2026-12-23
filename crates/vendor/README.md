# Patched crates

Copies of crates.io releases with a change that isn't released, used through `[patch.crates-io]` in
the root `Cargo.toml`. The changes are marked with `// Mudrix:`.

## matrix-sdk-indexeddb 0.20.1

In an encrypted store, the state that came with an invite was never deleted after joining: it was
looked up with the key of another table. The state store prefers that state, so in the web app a room
joined by invite kept its members, permissions and name from the time of the invite, and your own
entry was missing from the member list.

When updating `matrix-sdk`, check `save_changes` in `src/state_store/mod.rs` upstream. If it uses the
key of `STRIPPED_ROOM_STATE` to delete from that table, remove this copy and the patch entry;
otherwise copy the new release here and apply the two changes again.

## matrix-sdk-common 0.20.1

While the app and the iOS notification extension share a store, the SDK holds a lock in the crypto
database for as long as the encryption sync runs, and renewed it 20 times a second. Each renewal is
a database write, so an idle app kept the processor and the storage busy. The lease now lasts 1000 ms
instead of 500 and is renewed every 250 ms instead of 50 (`LEASE_DURATION_MS` and
`EXTEND_LEASE_EVERY_MS` in `src/cross_process_lock.rs`). Only iOS uses the lock, see `finish_build`
in `crates/core/src/client.rs`.

When updating `matrix-sdk`, look at these two values upstream: remove this copy and the patch entry
if they have become less frequent, otherwise copy the new release here and change them again. Both
processes come from the same build, so they always agree on the values.
