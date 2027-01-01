---
name: linkedin-posts
description: >-
  Draft, revise, format, and track LinkedIn posts and walkthrough visuals. Use
  natural human prose, LinkedIn-safe Unicode bold, glyph bullets, single blank
  lines, plain UTF-8 Windows clipboard delivery, and Knowledge Graph logging.
---

# LinkedIn Posts

Follow these rules when you draft, revise, format, or publish a LinkedIn post.

## 1. Ground Facts in the Knowledge Graph

1. Read existing post ideas (`act:post:*`) and prior drafts before you write.
2. Pull technical facts from the relevant project KG (`kg plan`, `kg context`, or `.kg/snapshot.json`).
3. Do not present planned features or mockups as live software.
4. Label every upcoming feature as a roadmap preview in both the post and the visual.
5. Log each previewed feature as an open action in the project KG.
6. Remove private career operations, severance details, salary numbers, private repo URLs, and credentials from all copy and visuals.

## 2. Write in a Human Engineering Voice

- Do not use em-dashes (`—`) or en-dashes (`–`). Use commas, periods, colons, or parentheses.
- Do not use generic hype or textbook openers. Start with a direct, candid observation or a real engineering trade-off.
- Ground each claim in real metrics, architecture boundaries, or shipped work.
- Keep the post between 250 and 350 words.
- End with one specific engineering question.

## 3. Format for Clean LinkedIn Paste

LinkedIn mangles Markdown syntax, hyphen bullets, and extra blank lines on paste.

- Do not leave Markdown `**bold**` markers in the final text.
- Convert bold hook lines, section headers, and bullet lead-ins to Unicode Mathematical Sans-Serif Bold (`A-Z` `U+1D5D4..`, `a-z` `U+1D5EE..`, `0-9` `U+1D7EC..`).
- Keep punctuation as plain ASCII.
- Use `▸ ` (`U+25B8`) followed by a Unicode-bold lead-in for each bullet item.
- Do not use `- ` or `* ` hyphens for bullet lists.
- Put one blank line between every paragraph, section header, and bullet item.
- Do not use double blank lines (`\n\n\n`).
- Do not add heavy divider bars (`━━━`) unless the user requests them.

Use this Python helper for Unicode Sans-Serif Bold:

```python
def bold_sans(s: str) -> str:
    out = []
    for ch in s:
        if "A" <= ch <= "Z":
            out.append(chr(0x1D5D4 + ord(ch) - ord("A")))
        elif "a" <= ch <= "z":
            out.append(chr(0x1D5EE + ord(ch) - ord("a")))
        elif "0" <= ch <= "9":
            out.append(chr(0x1D7EC + ord(ch) - ord("0")))
        else:
            out.append(ch)
    return "".join(out)
```

## 4. Deliver via Plain UTF-8 Clipboard

Chat code blocks add hidden HTML tags that break LinkedIn line breaks.

1. Save the canonical UTF-8 post file (for example, `tailored/linkedin_<slug>_post.md`).
2. Copy the plain UTF-8 text with Windows `\r\n` line endings directly to the clipboard:

```powershell
$text = [System.IO.File]::ReadAllText("<path-to-post.md>", [System.Text.Encoding]::UTF8).Trim()
$text = $text -replace "\r?\n", "`r`n"
Set-Clipboard -Value $text
```

3. Tell the user to press `Ctrl+V` in LinkedIn.

## 5. Export Media and Desktop Files

- For a single-attachment post, prefer a silent 15 to 26 second H.264 `yuv420p` (`+faststart`) MP4 over a multi-image collage or compressed GIF.
- Resolve the Windows Desktop path with `[Environment]::GetFolderPath('Desktop')`.
- Do not hardcode `C:\Users\<user>\Desktop` because OneDrive redirects the Desktop folder.

## 6. Log Published Posts in the Knowledge Graph

1. Mark the post action `done` with `--evidence` citing the date, post path, and media path.
2. Register the post file and media file with `kg upsert-artifact`.
3. Run `kg sync -g resume` to update `.kg/events.jsonl` and `.kg/snapshot.json`.
