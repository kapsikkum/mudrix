//! ``` anywhere in a line opens and closes a code block, as on Discord and in the web app's composer (`fences.ts`, which
//! follows the same rules). Markdown only knows them on lines of their own, so that is what they are turned into here.

use std::borrow::Cow;

struct Fence {
    start: usize,
    end: usize,
    ticks: usize,
}

fn ticks_at(text: &str, at: usize) -> usize {
    text[at..].bytes().take_while(|b| *b == b'`').count()
}

/// The next run of at least `least` backticks from `from` on
fn find_run(text: &str, from: usize, least: usize) -> Option<(usize, usize)> {
    let mut at = from;
    loop {
        at += text[at..].find('`')?;
        let ticks = ticks_at(text, at);
        if ticks >= least {
            return Some((at, ticks));
        }
        at += ticks;
    }
}

fn next_fence(text: &str, from: usize) -> Option<Fence> {
    let mut at = from;
    loop {
        let (start, ticks) = find_run(text, at, 3)?;
        if text[..start].ends_with('\\') {
            at = start + ticks;
            continue;
        }
        let (close, closing) = find_run(text, start + ticks, ticks)?;
        return Some(Fence {
            start,
            end: close + closing,
            ticks,
        });
    }
}

/// The language when nothing else is on the opening line and code follows it, and that code
fn language(content: &str) -> (&str, &str) {
    let split = content.split_once('\n').filter(|(first, rest)| {
        let first = first.trim_end();
        !first.is_empty()
            && !rest.trim().is_empty()
            && first
                .chars()
                .all(|c| c.is_alphanumeric() || "_+#.-".contains(c))
    });
    match split {
        Some((first, rest)) => (first.trim_end(), rest),
        None => ("", content),
    }
}

/// The code without the blank lines around it
fn trimmed(code: &str) -> &str {
    if !code.contains('\n') {
        return code.trim();
    }
    let mut code = code.trim_end();
    while let Some((first, rest)) = code.split_once('\n') {
        if !first.trim().is_empty() {
            break;
        }
        code = rest;
    }
    code
}

/// The `> ` signs a line starts with
fn quote_signs(line: &str) -> &str {
    let mut end = 0;
    while let Some(rest) = line[end..].trim_start_matches(' ').strip_prefix('>') {
        end = line.len() - rest.len();
        if rest.starts_with(' ') {
            end += 1;
        }
    }
    &line[..end]
}

fn is_list_marker(text: &str) -> bool {
    let text = text.trim();
    matches!(text, "-" | "*" | "+")
        || text
            .strip_suffix(['.', ')'])
            .is_some_and(|n| !n.is_empty() && n.bytes().all(|b| b.is_ascii_digit()))
}

pub(crate) fn on_own_lines(markdown: &str) -> Cow<'_, str> {
    let mut out = String::new();
    let mut copied = 0;
    let mut from = 0;
    while let Some(fence) = next_fence(markdown, from) {
        from = fence.end;
        let content = &markdown[fence.start + fence.ticks..fence.end];
        let content = content.trim_end_matches('`');
        if content.trim().is_empty() {
            continue;
        }
        let line_start = markdown[..fence.start].rfind('\n').map_or(0, |i| i + 1);
        let quote = quote_signs(&markdown[line_start..fence.start]);
        let unquoted = |line: &str| line.strip_prefix(quote).unwrap_or(line).to_owned();
        let content = content
            .split('\n')
            .enumerate()
            .map(|(i, line)| if i == 0 { line.into() } else { unquoted(line) })
            .collect::<Vec<_>>()
            .join("\n");
        let (lang, code) = language(&content);

        let line_from = line_start.max(copied);
        let before = &markdown[line_from..fence.start];
        let before = before.strip_prefix(quote).unwrap_or(before);
        let rest = &markdown[fence.end..];
        let rest_of_line = rest.split('\n').next().unwrap_or_default();
        let opens_line = line_from == line_start
            && (before.trim().is_empty() || is_list_marker(before))
            && (!lang.is_empty() || content.starts_with('\n'));
        let closes_line = rest_of_line.trim().is_empty()
            && content
                .rsplit_once('\n')
                .is_some_and(|(_, last)| last.trim().is_empty());
        if opens_line && closes_line {
            continue;
        }

        out.push_str(&markdown[copied..fence.start]);
        if !before.trim().is_empty() {
            out.push('\n');
            out.push_str(quote);
        }
        let ticks = "`".repeat(fence.ticks);
        out.push_str(&ticks);
        out.push_str(lang);
        for line in trimmed(code).split('\n') {
            out.push('\n');
            out.push_str(quote);
            out.push_str(line);
        }
        out.push('\n');
        out.push_str(quote);
        out.push_str(&ticks);
        copied = fence.end;
        if rest_of_line.trim().is_empty() {
            copied += rest_of_line.len();
        } else {
            copied += rest_of_line.len() - rest_of_line.trim_start().len();
            out.push('\n');
            out.push_str(quote);
        }
        from = copied;
    }
    if out.is_empty() {
        return Cow::Borrowed(markdown);
    }
    out.push_str(&markdown[copied..]);
    Cow::Owned(out)
}

#[cfg(test)]
mod tests {
    use super::on_own_lines;

    #[test]
    fn fences_get_lines_of_their_own() {
        for (typed, expected) in [
            ("```a b```", "```\na b\n```"),
            ("```js a()```", "```\njs a()\n```"),
            ("run ```npm i``` first", "run \n```\nnpm i\n```\nfirst"),
            ("look:```\na\nb\n```", "look:\n```\na\nb\n```"),
            ("```js\na\nb```", "```js\na\nb\n```"),
            ("```a``` and ```b```", "```\na\n```\nand \n```\nb\n```"),
            ("```\n\n  a\n```x", "```\n  a\n```\nx"),
            ("> see ```a\n> b;```", "> see \n> ```a\n> b;\n> ```"),
            ("é ```ü``` ß", "é \n```\nü\n```\nß"),
        ] {
            assert_eq!(on_own_lines(typed), expected, "{typed:?}");
        }
    }

    #[test]
    fn markdown_that_is_fine_stays() {
        for typed in [
            "plain",
            "```\na\n```",
            "text\n```js\na\n\nb\n```\nmore",
            "> ```\n> a\n> ```",
            "- ```\n  a\n  ```",
            "1. a\n```\nx\n```\n2. b",
            "````\n```\na\n````",
            "not ```closed",
            "``````",
            "\\```a```",
            "`a` ``b``",
        ] {
            assert_eq!(on_own_lines(typed), typed);
        }
    }

    #[test]
    fn a_block_in_a_line_is_sent_as_one() {
        assert_eq!(
            crate::content::markdown_to_html("run ```npm **i**``` first").as_deref(),
            Some("<p>run</p>\n<pre><code>npm **i**\n</code></pre>\n<p>first</p>\n")
        );
    }
}
