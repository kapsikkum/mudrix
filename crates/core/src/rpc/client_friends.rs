//! `MudrixClient`: mutual friends (#443). Actions take a user, never a room, so apps never deal
//! with duplicate friendship rooms; the core resolves `watchFriends` over all of them. The one
//! room-taking call is `friendshipPeerForRoom`, which only routes a direct link to the peer.

use super::{Listener, Subscription};
use crate::{Friend, FriendRequestsOpen, MudrixClient};

rpc_methods! {
    MudrixClient(this: MudrixClient) {
        /// Calls `listener` with the full friends list (friends, incoming and outgoing
        /// requests) now and on every change. Also runs the automatic clean-ups: ended and
        /// duplicate rooms, unseen declines while requests are closed, ignored users.
        watch fn watchFriends(listener: Listener<Vec<Friend>>) -> Subscription {
            let client = this.clone();
            let events = listener.clone();
            Ok(listener.watch(async move {
                client.watch_friends(|friends| events.emit(&friends)).await;
            }))
        }

        /// Calls `listener` with whether this account takes friend requests (the switch and
        /// "Block all invites" combined) now and on every change, keeping the public profile
        /// copy in step.
        watch fn watchFriendRequestsOpen(listener: Listener<bool>) -> Subscription {
            let client = this.clone();
            let events = listener.clone();
            Ok(listener.watch(async move {
                if let Err(error) = client
                    .watch_friend_requests_open(|open| events.emit(&open))
                    .await
                {
                    tracing::error!("friend requests open stream failed: {error}");
                }
            }))
        }

        /// The counterparty of a hidden friendship room, for routing a direct `/r/` or `/dm/`
        /// link to it (any duplicate room resolves, not just the friends-list representative).
        /// Null for ordinary, unknown, ended or suppressed rooms: a request declined unseen
        /// while requests are closed, or from an ignored user, never reveals its sender here.
        call fn friendshipPeerForRoom(room_id: String) -> Option<String> {
            Ok(this.friendship_peer_for_room(&room_id).await)
        }

        /// Sets whether this account takes friend requests. Turning it off declines waiting
        /// requests unseen; friends and sent requests stay.
        call fn setFriendRequestsOpen(open: bool) -> () {
            this.set_friend_requests_open(open).await
        }

        /// Rewrites the public `friend_requests_open` profile field from the switch and
        /// "Block all invites"; resolves to the effective state. For the app to call after
        /// toggling "Block all invites".
        call fn reconcileFriendRequestsOpen() -> bool {
            this.reconcile_friend_requests_open().await
        }

        /// Whether `user_id`'s profile says they take friend requests: "yes", "no" or
        /// "unknown" (missing, not a boolean, or unreadable — never a no).
        call fn friendRequestsOpenFor(user_id: String) -> FriendRequestsOpen {
            Ok(this.friend_requests_open_for(&user_id).await)
        }

        /// Sends a friend request to `user_id` and resolves to the friendship room ID.
        /// Re-reads their profile first: "no" fails, "unknown" fails unless
        /// `even_if_unknown`. Accepts instead when they already asked; a no-op (same room)
        /// when ours is already out or we're already friends.
        call fn sendFriendRequest(user_id: String, even_if_unknown: bool) -> String {
            this.send_friend_request(&user_id, even_if_unknown).await
        }

        /// Accepts `user_id`'s friend request: joins the room and checks its real state
        /// before it may be hidden as a friendship.
        call fn acceptFriendRequest(user_id: String) -> () {
            this.accept_friend_request(&user_id).await
        }

        /// Declines `user_id`'s friend request. The sender is told nothing.
        call fn declineFriendRequest(user_id: String) -> () {
            this.decline_friend_request(&user_id).await
        }

        /// Cancels our outgoing request to `user_id`: the invite is withdrawn first, then
        /// the room left and forgotten, so it disappears from their list too.
        call fn cancelFriendRequest(user_id: String) -> () {
            this.cancel_friend_request(&user_id).await
        }

        /// Ends the friendship with `user_id` in every room shared with them.
        call fn removeFriend(user_id: String) -> () {
            this.remove_friend(&user_id).await
        }

        /// Blocks `user_id` and ends the friendship: ignore first (the server then stops
        /// their requests), then withdraw/decline, leave and forget. Not a ban.
        call fn blockFriend(user_id: String) -> () {
            this.block_friend(&user_id).await
        }
    }
}
