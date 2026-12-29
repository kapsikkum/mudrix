# Make your own cosmetics

There are four kinds of cosmetics, and each one is an image with a transparent background:

- **Decoration:** goes around your profile picture.
- **Nameplate:** sits behind your name in member and friend lists.
- **Frame:** goes around your profile card.
- **Effect:** plays on top of your profile card.

Anyone can upload cosmetics for themselves. Only other people using Mudrix can see them.

## Upload one

1. Open **Settings → Cosmetics** and pick a tab: **Decorations**, **Effects**, **Nameplates** or **Frames**.
2. Under **My uploads**, choose **Upload** and pick your image. In a browser or the desktop app you can also drop or
   paste it.
3. You're now wearing it. The preview shows how it looks to other people.

If you upload several images at once, none of them is worn until you pick one. To take something off, pick it again.
To rename or delete an upload, open the menu next to its name.

## Sizes and templates

| Kind       | Size in pixels                                                                     | Largest file |
| ---------- | ---------------------------------------------------------------------------------- | ------------ |
| Decoration | [480 × 480](templates/decoration.png)                                              | 10 MB        |
| Nameplate  | [900 × 180](templates/nameplate.png)                                               | 10 MB        |
| Frame      | [640 × 1232](templates/tall-frame.png) or [640 × 928](templates/compact-frame.png) | 15 MB        |
| Effect     | [450 × 880](templates/effect.png)                                                  | 15 MB        |

Each size links to a template. Open it in your drawing app, add a new layer and draw on that. Green areas are good places
for your art. Red areas are where buttons and the status dot go, so keep them clear. **Hide the template before you
export**, or it becomes part of your image.

These sizes work well, but they aren't required. If you use another size, keep the same proportions.

Mudrix accepts PNG, GIF, WebP and animated PNG (APNG). Use PNG for a still image and animated WebP for a moving one. GIF
works too, but its edges look rough because it can't do partly transparent pixels.

## Decorations

The circle in the middle of the template, 400 pixels wide, is your profile picture. The 40 pixels around it are for the
decoration. You can overlap the picture a little, but leave the face visible.

- Export the whole square, including the empty space around your art. If you crop it, the decoration comes out too big.
- Leave the bottom right corner clear for the status dot.
- Decorations are often shown very small, so thin lines and tiny details disappear. Check yours in a member list.

## Nameplates

Your name covers the left half of a nameplate, and Mudrix fades out the art behind it. Put the important part of your
picture on the right, but not right at the edge.

Lists can be narrow or wide, so parts of the image get cut off. Keep important details away from the top and bottom too.
In languages that are read from right to left, your name is on the right and the art shows on the left.

## Frames

A frame is stretched to fit the profile card, and cards have different heights. Someone with a long bio has a taller card
than someone without one. This means that circles, faces and text in a frame can look stretched.

- Use shapes that still look fine when stretched, such as lines, vines or patterns.
- Keep the sides narrow, about 30 pixels on the template, and leave the middle empty.
- Use the tall template if you have a bio, and the short one if you don't.

If you want a frame that never looks stretched, or one that sticks out past the card, see
[Frames in three pieces](#advanced-frames-in-three-pieces).

## Effects

An effect is never stretched. It is scaled to cover the whole card, starting at the top. On a short card the bottom of the
effect is cut off, and on a very tall card the sides are. Put the important part near the top.

- Keep most of the movement along the edges, so people can still read your profile.
- Make the last frame lead smoothly into the first, so the loop has no visible jump.
- Set the animation to repeat forever when you export it.

People can turn effects off, and those who have reduced motion turned on see a still image.

## If the file is too large

Try these in order:

1. Export as animated WebP instead of GIF or APNG.
2. Use fewer frames. 12 to 15 per second is usually enough.
3. Make the image smaller, but keep its proportions.

For pixel art, draw it small and enlarge it by a whole number (2×, 3×, 4×) with "nearest neighbour" scaling. That keeps the
pixels sharp.

## If it doesn't show up

- Check that **Show cosmetic packs** is on, at the bottom of **Settings → Cosmetics**.
- If only effects are missing, check **Settings → Appearance → Profile effects**.
- Other people need to use Mudrix and have these settings on too.

## Share with a room

A room can have a pack of cosmetics that everyone in it can wear. Open **Room settings → Cosmetics** and choose
**Create pack**. If you can't, you don't have permission to change the room's packs. Ask an admin to add your images.

Members find the pack in their own **Settings → Cosmetics**.

## Advanced: frames in three pieces

A frame can also be made of three images: a top, a centre and a bottom. The top and bottom keep their shape, and only the
centre stretches when the card gets taller. The pieces can also stick out past the card.

![A frame on a short card and on a tall card. The top and bottom pieces look the same on both. Only the centre piece is longer on the tall card.](templates/frame-layers.svg)

You can't upload these in Settings yet. They have to be added to a room pack by hand, as described in
[Add them to a pack](#advanced-add-them-to-a-pack).

| Piece  | Size in pixels                      | What goes where                                                             |
| ------ | ----------------------------------- | --------------------------------------------------------------------------- |
| Top    | [1320 × 714](templates/top.png)     | The top 302 pixels stick out above the card. The other 412 are on the card. |
| Centre | [1320 × 1560](templates/center.png) | Covers the full height of the card. Draw only on the sides.                 |
| Bottom | [1320 × 360](templates/bottom.png)  | The top 212 pixels are on the card. The other 148 stick out below it.       |

- All three pieces are 1320 pixels wide. The card is the 1200 pixels in the middle, which leaves 60 on each side that
  stick out.
- The top piece can be taller or shorter. The lowest 412 pixels are always on the card, and the rest sticks out above it.
  For the bottom piece, the first 212 pixels are always on the card.
- Let the pieces overlap a little where they meet, so there is no gap.
- Don't crop the empty space, or the pieces won't line up.

## Advanced: an effect with an intro

An effect can start with an intro that plays once each time someone opens your profile, followed by the normal loop. You
need two files with the same size:

1. The **intro**, as an animated PNG (APNG). Other formats don't work for the intro.
2. The **loop**, as an animated WebP, APNG or GIF.

End the intro on the first frame of the loop, so you don't see the switch. The loop should also look good without the intro,
because some people will only see the loop.

## Advanced: add them to a pack

Frames in three pieces and effects with an intro need an entry in a room pack that you write yourself. You need permission
to change the room's packs, and a Matrix app or tool that can edit room state.

1. Upload every image to your Matrix server and note its address, which starts with `mxc://`.
2. Open the room's pack. It is a state event of the type `im.ponies.room_emotes` or `m.room.image_pack`. If the room has
   both with the same state key, make the same change in both.
3. Add an entry to `images`, and leave the entries that are already there. Use your own names and addresses:

```json
{
  "garden_frame": {
    "body": "Garden",
    "usage": ["profile_frame"],
    "url": "mxc://example.org/preview",
    "info": {
      "pieces": [
        { "pos": "top", "layer": "front", "url": "mxc://example.org/top" },
        { "pos": "center", "layer": "back", "url": "mxc://example.org/centre" },
        { "pos": "bottom", "layer": "front", "url": "mxc://example.org/bottom" }
      ]
    }
  },
  "garden_effect": {
    "body": "Garden petals",
    "usage": ["profile_effect"],
    "url": "mxc://example.org/loop",
    "info": {
      "io.github.kapsikkum.mudrix.effect_intro": "mxc://example.org/intro"
    }
  }
}
```

- `body` is the name people see.
- For a frame, `url` is a picture of the whole frame. It is shown in **Settings → Cosmetics**.
- `layer` says whether a piece is drawn in front of the card or behind it.
- For an effect, `url` is the loop. Every effect with an intro needs a loop file of its own, because Mudrix uses the loop
  to find the intro.
