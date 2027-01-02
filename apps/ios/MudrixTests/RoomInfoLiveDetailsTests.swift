import MudrixCore
import XCTest
@testable import Mudrix

final class RoomInfoLiveDetailsTests: XCTestCase {
    private func makeRoom(
        name: String? = "Room",
        avatarUrl: String? = nil,
        direct: Bool = false,
        dmUserId: String? = nil,
        dmUserAvatar: String? = nil,
        isEncrypted: Bool = false,
        isFavourite: Bool = false,
        memberCount: Int = 2
    ) -> RoomSummary {
        RoomSummary(
            id: "!room:example.org", name: name, avatarUrl: avatarUrl, isDirect: direct, isInvite: false,
            isFavourite: isFavourite, unreadMessages: 0, unreadMentions: 0, unreadThreads: 0,
            unreadNotifications: 0, markedUnread: false, isVoice: false, isLowPriority: false,
            isArchived: false, isTombstoned: false, isEncrypted: isEncrypted, dmUserId: dmUserId,
            memberCount: memberCount, callParticipants: [], inCall: false, inCallElsewhere: false,
            isSpace: false, isKnocked: false, dmUserAvatar: dmUserAvatar, isEmpty: false, canPost: true
        )
    }

    private func makePermissions(
        changeName: Bool = false,
        changeTopic: Bool = false,
        changeAvatar: Bool = false,
        invite: Bool = false,
        pin: Bool = false,
        manageWidgets: Bool = false,
        enableEncryption: Bool = false
    ) -> RoomPermissions {
        RoomPermissions(
            sendMessages: true, react: true, redactOwn: true, invite: invite, kick: false, ban: false,
            redactOthers: false, changeName: changeName, changeTopic: changeTopic, changeAvatar: changeAvatar,
            changePermissions: false, pin: pin, manageWidgets: manageWidgets, enableEncryption: enableEncryption
        )
    }

    private func makeDetails(
        name: String? = nil,
        topic: String? = nil,
        avatarUrl: String? = nil,
        canonicalAlias: String? = nil,
        isEncrypted: Bool = false,
        historyReaders: HistoryReaders = .newMembers,
        isPublic: Bool = false,
        isFavourite: Bool = false,
        memberCount: Int = 2,
        pinnedEventIds: [String] = [],
        permissions: RoomPermissions? = nil
    ) -> RoomDetails {
        RoomDetails(
            id: "!room:example.org", name: name, topic: topic, topicHtml: nil, topicBlocks: [],
            avatarUrl: avatarUrl, canonicalAlias: canonicalAlias, isEncrypted: isEncrypted,
            historyReaders: historyReaders, isPublic: isPublic, isDirect: false, isSpace: false,
            isFavourite: isFavourite, memberCount: memberCount, pinnedEventIds: pinnedEventIds,
            ownPowerLevel: nil, permissions: permissions ?? makePermissions()
        )
    }

    func testLiveRoomDetailsUpdateTheHistoryChipAndRefreshableFields() throws {
        let room = makeRoom()
        let before = RoomInfoFields(
            details: makeDetails(name: "Old", isEncrypted: false, historyReaders: .newMembers), room: room, partnerAvatar: nil
        )
        XCTAssertEqual(before.historyReaders, HistoryReaders.newMembers)
        XCTAssertFalse(before.encrypted)

        let after = RoomInfoFields(
            details: makeDetails(
                name: "New", topic: "Topic", avatarUrl: "mxc://example.org/avatar",
                canonicalAlias: "#new:example.org", isEncrypted: true, historyReaders: .anyone,
                isPublic: true, isFavourite: true, memberCount: 5, pinnedEventIds: ["$a", "$b"],
                permissions: makePermissions(
                    changeName: true, changeTopic: true, changeAvatar: true, invite: true,
                    pin: true, manageWidgets: true, enableEncryption: true
                )
            ),
            room: room, partnerAvatar: nil
        )
        XCTAssertEqual(after.name, "New")
        XCTAssertEqual(after.topic, "Topic")
        XCTAssertEqual(after.avatarUrl, "mxc://example.org/avatar")
        XCTAssertTrue(after.hasCustomAvatar)
        XCTAssertEqual(after.alias, "#new:example.org")
        XCTAssertEqual(after.pinnedCount, 2)
        XCTAssertTrue(after.isFavourite)
        XCTAssertEqual(after.memberCount, 5)
        XCTAssertTrue(after.encrypted)
        XCTAssertEqual(after.historyReaders, HistoryReaders.anyone)
        XCTAssertTrue(after.isPublic)
        let updated = try XCTUnwrap(after.permissions)
        XCTAssertTrue(updated.changeName)
        XCTAssertTrue(updated.changeTopic)
        XCTAssertTrue(updated.changeAvatar)
        XCTAssertTrue(updated.invite)
        XCTAssertTrue(updated.pin)
        XCTAssertTrue(updated.manageWidgets)
        XCTAssertTrue(updated.enableEncryption)
    }

    func testMissingDetailsKeepRoomSummaryFallbacksAndLeavePermissionsUnset() {
        let room = makeRoom(
            name: "Fallback", avatarUrl: "mxc://example.org/room", isEncrypted: true,
            isFavourite: true, memberCount: 4
        )
        let fields = RoomInfoFields(details: nil, room: room, partnerAvatar: nil)
        XCTAssertEqual(fields.name, "Fallback")
        XCTAssertEqual(fields.avatarUrl, "mxc://example.org/room")
        XCTAssertFalse(fields.hasCustomAvatar)
        XCTAssertTrue(fields.encrypted)
        XCTAssertTrue(fields.isFavourite)
        XCTAssertEqual(fields.memberCount, 4)
        XCTAssertNil(fields.historyReaders)
        XCTAssertNil(fields.permissions)
    }

    func testDirectChatAvatarsKeepPartnerFallbackWhileCustomAvatarsWin() {
        let room = makeRoom(direct: true, dmUserId: "@bob:example.org", dmUserAvatar: "mxc://example.org/bob")
        XCTAssertEqual(RoomInfoFields(details: nil, room: room, partnerAvatar: nil).avatarUrl, "mxc://example.org/bob")
        XCTAssertEqual(RoomInfoFields(details: makeDetails(), room: room, partnerAvatar: nil).avatarUrl, "mxc://example.org/bob")
        XCTAssertEqual(
            RoomInfoFields(details: makeDetails(), room: room, partnerAvatar: "mxc://example.org/profile").avatarUrl,
            "mxc://example.org/profile"
        )
        XCTAssertEqual(
            RoomInfoFields(
                details: makeDetails(avatarUrl: "mxc://example.org/custom"), room: room,
                partnerAvatar: "mxc://example.org/profile"
            ).avatarUrl,
            "mxc://example.org/custom"
        )
        XCTAssertNil(RoomInfoFields(details: makeDetails(), room: makeRoom(), partnerAvatar: nil).avatarUrl)
    }
}
