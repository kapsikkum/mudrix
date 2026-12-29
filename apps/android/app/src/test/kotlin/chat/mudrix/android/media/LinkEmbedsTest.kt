package chat.mudrix.android.media

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class LinkEmbedsTest {
    private fun match(url: String) = LinkEmbeds.match(url)?.let { it.service to it.url }

    @Test
    fun xPostsAndShortLinks() {
        assertEquals(LinkEmbedService.x to "https://x.com/JesseCohenInv/status/2120962452137431338", match("https://twitter.com/JesseCohenInv/status/2120962452137431338?s=20"))
        assertEquals(LinkEmbedService.x to "https://x.com/i/status/123", match("https://x.com/i/web/status/123"))
        assertEquals(LinkEmbedService.x to "https://x.com/jack/status/20", match("https://fxtwitter.com/jack/status/20"))
        // Can lead anywhere, and embeds.now refuses it
        assertNull(match("https://t.co/abc"))
        assertEquals(LinkEmbedService.x to "https://x.com/JesseCohenInv", match("https://x.com/JesseCohenInv"))
        assertNull(match("https://x.com/explore"))
        assertNull(match("https://x.com/way_too_long_user_name_here/status/1"))
    }

    @Test
    fun instagram() {
        assertEquals(LinkEmbedService.instagram to "https://www.instagram.com/p/CzAbC12/", match("https://www.instagram.com/p/CzAbC12/?igsh=x"))
        assertEquals(LinkEmbedService.instagram to "https://www.instagram.com/reel/CzAbC12/", match("https://instagram.com/reels/CzAbC12"))
        assertEquals(LinkEmbedService.instagram to "https://www.instagram.com/p/CzAbC12/", match("https://instagram.com/tv/CzAbC12"))
        assertEquals(LinkEmbedService.instagram, LinkEmbeds.match("https://www.instagram.com/share/BAbc")?.service)
        assertEquals(LinkEmbedService.instagram to "https://www.instagram.com/reel/CzAbC12/", match("https://www.instagram.com/someone/reel/CzAbC12/"))
        assertEquals(LinkEmbedService.instagram to "https://www.instagram.com/someone/", match("https://www.instagram.com/someone/?hl=en"))
        assertNull(match("https://www.instagram.com/explore/"))
    }

    @Test
    fun tiktok() {
        assertEquals(
            LinkEmbedService.tiktok to "https://www.tiktok.com/@sanilarena/video/7709628307104468255",
            match("https://www.tiktok.com/@sanilarena/video/7709628307104468255?lang=en"),
        )
        assertEquals(LinkEmbedService.tiktok, LinkEmbeds.match("https://vm.tiktok.com/ZMabc/")?.service)
        assertEquals(LinkEmbedService.tiktok, LinkEmbeds.match("https://www.tiktok.com/t/ZTabc/")?.service)
        assertNull(match("https://www.tiktok.com/@sanilarena"))
    }

    @Test
    fun reddit() {
        assertEquals(
            LinkEmbedService.reddit to "https://www.reddit.com/r/steinsgate/comments/1ig9m0c/steinsgate_pilgrimage_akihabara/",
            match("https://old.reddit.com/r/steinsgate/comments/1ig9m0c/steinsgate_pilgrimage_akihabara/?x=1"),
        )
        assertEquals(LinkEmbedService.reddit to "https://redd.it/1ig9m0c", match("https://redd.it/1ig9m0c"))
        assertEquals(LinkEmbedService.reddit, LinkEmbeds.match("https://www.reddit.com/r/steinsgate/s/abcDEF")?.service)
        assertNull(match("https://www.reddit.com/r/steinsgate/"))
    }

    @Test
    fun facebook() {
        assertEquals(LinkEmbedService.facebook to "https://www.facebook.com/watch/?v=123456", match("https://facebook.com/watch/?v=123456"))
        assertEquals(LinkEmbedService.facebook to "https://www.facebook.com/reel/987", match("https://m.facebook.com/reel/987"))
        assertEquals(LinkEmbedService.facebook to "https://www.facebook.com/someone/posts/pfbid0abc", match("https://www.facebook.com/someone/posts/pfbid0abc"))
        assertEquals(LinkEmbedService.facebook, LinkEmbeds.match("https://www.facebook.com/share/p/abc/")?.service)
        assertEquals(LinkEmbedService.facebook, LinkEmbeds.match("https://fb.watch/abc/")?.service)
        assertNull(match("https://www.facebook.com/someone"))
    }

    @Test
    fun threadsBlueskyPinterestLinkedinTumblr() {
        assertEquals(LinkEmbedService.threads to "https://www.threads.net/@zuck/post/Cabc_1", match("https://www.threads.com/@zuck/post/Cabc_1?xmt=1"))
        assertEquals(
            LinkEmbedService.bluesky to "https://bsky.app/profile/tapenori.bsky.social/post/3n2bm4iim3kqh",
            match("https://bsky.app/profile/tapenori.bsky.social/post/3n2bm4iim3kqh"),
        )
        assertEquals(LinkEmbedService.bluesky to "https://bsky.app/profile/tapenori.bsky.social", match("https://bsky.app/profile/tapenori.bsky.social"))
        assertEquals(LinkEmbedService.threads to "https://www.threads.net/@zuck", match("https://www.threads.com/@zuck"))
        assertEquals(LinkEmbedService.pinterest to "https://www.pinterest.com/pin/12345678/", match("https://de.pinterest.com/pin/12345678/"))
        assertEquals(LinkEmbedService.pinterest, LinkEmbeds.match("https://pin.it/abc")?.service)
        assertEquals(LinkEmbedService.linkedin, LinkEmbeds.match("https://www.linkedin.com/posts/someone_abc-activity-123")?.service)
        assertEquals(
            LinkEmbedService.linkedin to "https://www.linkedin.com/feed/update/urn:li:activity:123/",
            match("https://www.linkedin.com/feed/update/urn:li:activity:123"),
        )
        assertEquals(LinkEmbedService.linkedin, LinkEmbeds.match("https://lnkd.in/abc")?.service)
        assertEquals(LinkEmbedService.tumblr to "https://www.tumblr.com/staff/1234567", match("https://staff.tumblr.com/post/1234567/slug"))
        assertEquals(LinkEmbedService.tumblr to "https://www.tumblr.com/staff/1234567", match("https://www.tumblr.com/staff/1234567/slug"))
        assertNull(match("https://www.tumblr.com/"))
    }

    @Test
    fun mastodonOnAnyInstanceButNotOnOtherServices() {
        assertEquals(
            LinkEmbedService.mastodon to "https://mastodon.social/@Mastodon/116839714185151652",
            match("https://mastodon.social/@Mastodon/116839714185151652"),
        )
        assertEquals(LinkEmbedService.mastodon, LinkEmbeds.match("https://fosstodon.org/users/someone/statuses/1234567")?.service)
        assertEquals(LinkEmbedService.mastodon, LinkEmbeds.match("https://example.social/web/@a@other.net/109876543")?.service)
        assertNull(match("https://mastodon.social/@Mastodon"))
        assertNull(match("https://www.threads.com/@team/1234"))
        assertNull(match("https://www.youtube.com/@channel/1234"))
    }

    @Test
    fun spotifyAndMakerworld() {
        val id = "4PTG3Z6ehGkBFwjybzWkR8"
        assertEquals(LinkEmbedService.spotify to "https://open.spotify.com/track/$id", match("https://open.spotify.com/intl-de/track/$id?si=abc"))
        assertEquals(LinkEmbedService.spotify to "https://open.spotify.com/album/$id", match("https://open.spotify.com/embed/album/$id"))
        assertEquals(LinkEmbedService.spotify to "https://open.spotify.com/user/some%20one", match("https://open.spotify.com/user/some%20one"))
        assertEquals(LinkEmbedService.spotify, LinkEmbeds.match("https://spotify.link/abc")?.service)
        assertNull(match("https://open.spotify.com/track/short"))
        assertNull(match("https://open.spotify.com/search/$id"))
        assertEquals(LinkEmbedService.makerworld to "https://makerworld.com/en/models/1234567", match("https://makerworld.com/de/models/1234567-a-sign#profileId-1"))
        assertNull(match("https://makerworld.com/en/@someone/1234"))
    }

    @Test
    fun linksWithTheEmbedsNowAddressStandForTheOriginal() {
        val id = "4PTG3Z6ehGkBFwjybzWkR8"
        val post = LinkEmbedService.x to "https://x.com/jack/status/20"
        assertEquals(post, match("https://embeds.now/x.com/jack/status/20"))
        assertEquals(post, match("https://www.embeds.now/https://x.com/jack/status/20"))
        assertEquals(post, match("https://embeds.now/https:/twitter.com/jack/status/20"))
        assertEquals(post, match("https://x.embeds.now/jack/status/20"))
        assertEquals(LinkEmbedService.spotify to "https://open.spotify.com/track/$id", match("https://sp.embeds.now/track/$id"))
        assertEquals(LinkEmbedService.spotify to "https://open.spotify.com/album/$id", match("https://embeds.now/album/$id"))
        for (nothing in listOf("", "/nvidia", "/embeds.now/x.com/jack", "/localhost/admin", "/192.168.1.1/@a/12345")) {
            assertNull(nothing, match("https://embeds.now$nothing"))
        }
        assertNull(match("https://nope.embeds.now/jack"))
        assertEquals("https://youtube.com/watch?v=dQw4w9WgXcQ", LinkEmbeds.unwrapped("https://yt.embeds.now/watch?v=dQw4w9WgXcQ"))
        assertEquals("https://example.com/a", LinkEmbeds.unwrapped("https://example.com/a"))
    }

    @Test
    fun hostsMustBePublicHttpsNames() {
        assertEquals(LinkEmbedService.x to "https://x.com/a/status/1", match("http://x.com/a/status/1"))
        assertNull(match("ftp://x.com/a/status/1"))
        assertNull(match("https://127.0.0.1/@a/12345"))
        assertNull(match("https://localhost/@a/12345"))
        assertNull(match("https://printer.local/@a/12345"))
        assertNull(match("https://user:pw@x.com/a/status/1"))
        assertNull(match("https://x.com:8443/a/status/1"))
        assertNull(match("https://[::1]/@a/12345"))
        assertNull(match("not a link"))
        assertNull(match("https://example.com/" + "a".repeat(2100)))
    }

    @Test
    fun plansFollowTheMode() {
        assertEquals(LinkEmbedPlan.none, LinkEmbeds.plan(LinkEmbedMode.off))
        assertEquals(LinkEmbedPlan.prompt, LinkEmbeds.plan(LinkEmbedMode.ask))
        assertEquals(LinkEmbedPlan.card, LinkEmbeds.plan(LinkEmbedMode.on))
    }

    @Test
    fun serviceTableMatchesTheWeb() {
        assertEquals(
            listOf(
                "youtubeEmbeds", "spotifyCards", "xEmbeds", "instagramEmbeds", "tiktokEmbeds", "redditEmbeds", "facebookEmbeds",
                "threadsEmbeds", "blueskyEmbeds", "mastodonEmbeds", "pinterestEmbeds", "linkedinEmbeds", "tumblrEmbeds", "makerworldEmbeds",
            ),
            LinkEmbedService.entries.map { it.prefKey },
        )
        assertEquals(listOf(LinkEmbedService.youtube), LinkEmbedService.players)
        assertEquals(13, LinkEmbedService.cards.size)
    }
}
