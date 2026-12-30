//! Moves an MP4's index (`moov`) in front of its media data. Phones and recorders write it last,
//! and a player then needs the end of the file before it can show anything, which most
//! homeservers can't serve on its own. Nothing is re-encoded and the size stays the same.

use std::ops::Range;

struct Atom {
    kind: [u8; 4],
    range: Range<usize>,
    /// Where its content starts
    body: usize,
}

/// The atoms in `range`, or nothing when they don't fill it exactly
fn atoms(data: &[u8], range: Range<usize>) -> Option<Vec<Atom>> {
    let mut found = Vec::new();
    let mut at = range.start;
    while at < range.end {
        let header = data.get(at..range.end)?.get(..8)?;
        let kind = header[4..8].try_into().ok()?;
        let (size, header_len) = match u32::from_be_bytes(header[..4].try_into().ok()?) {
            0 => (range.end - at, 8),
            1 => {
                let size = data.get(at + 8..range.end)?.get(..8)?;
                let size = u64::from_be_bytes(size.try_into().ok()?);
                (usize::try_from(size).ok()?, 16)
            }
            size => (size as usize, 8),
        };
        let end = at.checked_add(size)?;
        if size < header_len || end > range.end {
            return None;
        }
        found.push(Atom {
            kind,
            range: at..end,
            body: at + header_len,
        });
        at = end;
    }
    Some(found)
}

/// Adds `by` to every chunk offset under `range` that points into `moved`
fn shift_offsets(moov: &mut [u8], range: Range<usize>, moved: &Range<u64>, by: u64) -> Option<()> {
    for atom in atoms(moov, range)? {
        let width = match &atom.kind {
            b"trak" | b"mdia" | b"minf" | b"stbl" => {
                shift_offsets(moov, atom.body..atom.range.end, moved, by)?;
                continue;
            }
            b"stco" => 4,
            b"co64" => 8,
            // A compressed index, or offsets kept in places this doesn't know
            b"cmov" | b"saio" => return None,
            _ => continue,
        };
        // Version and flags, then the number of entries
        let table = moov.get_mut(atom.body..atom.range.end)?;
        let count = u32::from_be_bytes(table.get(4..8)?.try_into().ok()?) as usize;
        let entries = table.get_mut(8..8usize.checked_add(count.checked_mul(width)?)?)?;
        for entry in entries.chunks_exact_mut(width) {
            let offset = entry.iter().fold(0u64, |n, byte| n << 8 | u64::from(*byte));
            if !moved.contains(&offset) {
                continue;
            }
            let shifted = offset.checked_add(by)?;
            if width == 4 {
                entry.copy_from_slice(&u32::try_from(shifted).ok()?.to_be_bytes());
            } else {
                entry.copy_from_slice(&shifted.to_be_bytes());
            }
        }
    }
    Some(())
}

/// Puts the index first when it comes after the media data; leaves anything else as it is.
pub(crate) fn move_index_first(data: &mut [u8]) -> bool {
    let Some((moov, start, len)) = moved_index(data) else {
        return false;
    };
    data[start..start + len + moov.len()].rotate_right(moov.len());
    data[start..start + moov.len()].copy_from_slice(&moov);
    true
}

/// The index with its offsets corrected, where it goes, and how many bytes it moves over
fn moved_index(data: &[u8]) -> Option<(Vec<u8>, usize, usize)> {
    let top = atoms(data, 0..data.len())?;
    let first = |kind: &[u8; 4]| top.iter().find(|atom| &atom.kind == kind);
    if first(b"ftyp").is_none() || first(b"moof").is_some() {
        return None;
    }
    let (moov, mdat) = (first(b"moov")?, first(b"mdat")?);
    if moov.range.start < mdat.range.start {
        return None;
    }
    let mut index = data[moov.range.clone()].to_vec();
    let (len, body) = (index.len(), moov.body - moov.range.start);
    // An index that runs to the end of the file has no size of its own; it needs one now
    if index[..4] == [0; 4] {
        index[..4].copy_from_slice(&u32::try_from(len).ok()?.to_be_bytes());
    }
    let moved = mdat.range.start as u64..moov.range.start as u64;
    shift_offsets(&mut index, body..len, &moved, len as u64)?;
    Some((index, mdat.range.start, moov.range.start - mdat.range.start))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn atom(kind: &[u8; 4], body: &[u8]) -> Vec<u8> {
        let mut atom = ((body.len() + 8) as u32).to_be_bytes().to_vec();
        atom.extend(kind);
        atom.extend(body);
        atom
    }

    fn index(table: Vec<u8>) -> Vec<u8> {
        let stbl = atom(b"stbl", &table);
        atom(
            b"moov",
            &atom(b"trak", &atom(b"mdia", &atom(b"minf", &stbl))),
        )
    }

    fn stco(offsets: &[u32]) -> Vec<u8> {
        let mut body = vec![0; 4];
        body.extend((offsets.len() as u32).to_be_bytes());
        offsets.iter().for_each(|o| body.extend(o.to_be_bytes()));
        atom(b"stco", &body)
    }

    fn co64(offsets: &[u64]) -> Vec<u8> {
        let mut body = vec![0; 4];
        body.extend((offsets.len() as u32).to_be_bytes());
        offsets.iter().for_each(|o| body.extend(o.to_be_bytes()));
        atom(b"co64", &body)
    }

    #[test]
    fn the_index_moves_first_and_still_points_at_the_same_data() {
        let ftyp = atom(b"ftyp", b"isom");
        let media = ftyp.len() + 8;
        for table in [
            stco(&[media as u32, media as u32 + 4]),
            co64(&[media as u64, media as u64 + 4]),
        ] {
            let wide = table[4..8] == *b"co64";
            let moov = index(table);
            let mut file = [ftyp.clone(), atom(b"mdat", b"onetwo.."), moov.clone()].concat();
            let size = file.len();
            assert!(move_index_first(&mut file));
            assert_eq!(file.len(), size);
            let kinds: Vec<_> = atoms(&file, 0..size)
                .unwrap()
                .iter()
                .map(|a| a.kind)
                .collect();
            assert_eq!(kinds, [*b"ftyp", *b"moov", *b"mdat"]);
            // The table is the last thing in the index
            let end = ftyp.len() + moov.len();
            let last = if wide {
                u64::from_be_bytes(file[end - 8..end].try_into().unwrap()) as usize
            } else {
                u32::from_be_bytes(file[end - 4..end].try_into().unwrap()) as usize
            };
            assert_eq!(&file[last..last + 4], b"wo..");
            assert!(!move_index_first(&mut file), "already first");
        }
    }

    #[test]
    fn anything_unexpected_is_left_alone() {
        let ftyp = atom(b"ftyp", b"isom");
        let mdat = atom(b"mdat", b"data");
        let mut broken = index(stco(&[24]));
        let at = broken.len() - 5;
        broken[at] = 200; // more entries than there are
        let mut cut = [ftyp.clone(), mdat.clone(), index(stco(&[24]))].concat();
        cut.truncate(cut.len() - 3);
        for original in [
            Vec::new(),
            b"not a video at all".to_vec(),
            [ftyp.clone(), mdat.clone()].concat(),
            [ftyp.clone(), mdat.clone(), broken].concat(),
            [
                ftyp.clone(),
                mdat.clone(),
                atom(b"moov", &atom(b"cmov", b"")),
            ]
            .concat(),
            [atom(b"moof", b""), ftyp, mdat, index(stco(&[24]))].concat(),
            cut,
        ] {
            let mut file = original.clone();
            assert!(!move_index_first(&mut file));
            assert_eq!(file, original);
        }
    }
}
