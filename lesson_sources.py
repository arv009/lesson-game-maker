"""Reads teacher materials (files and web links) as plain text for the game brief.

Files: PowerPoint (.pptx), Word (.docx), PDF, and text files. Links: web pages, and shared
Google Docs / Slides (they must be shared as "Anyone with the link").
"""

from __future__ import annotations

import io
import ipaddress
import re
import socket
import zipfile
from html import unescape
from urllib.parse import urljoin, urlparse

import requests

FILE_TYPES = ["pptx", "docx", "pdf", "txt", "md"]
MAX_FILE_MB = 20
MAX_CHARS_EACH = 15_000    # text kept from one file or link
MAX_CHARS_ALL = 40_000     # text kept from all materials together
MAX_DOWNLOAD = 5_000_000   # bytes read from one link


def _clean(text: str) -> str:
    text = re.sub(r"[ \t ]+", " ", text)
    text = re.sub(r"\n\s*\n\s*\n+", "\n\n", text)
    return text.strip()


def _xml_text(xml: str, tag: str, para: str) -> str:
    """Text of every <tag> element, with a new line at each paragraph."""
    xml = re.sub(rf"</{para}>", "\n", xml)
    parts = re.findall(rf"<{tag}(?:\s[^>]*)?>([^<]*)</{tag}>|(\n)", xml)
    return unescape("".join(t or nl for t, nl in parts))


MAX_UNZIPPED = 20_000_000  # bytes per part inside a .pptx/.docx: a small file can unzip into gigabytes


def _read(z: zipfile.ZipFile, name: str) -> str:
    """One part of an Office file as text, refusing parts that unzip into something huge (a zip bomb)."""
    if z.getinfo(name).file_size > MAX_UNZIPPED:
        raise ValueError("This file has a part that is too big to read.")
    with z.open(name) as f:
        return f.read(MAX_UNZIPPED + 1)[:MAX_UNZIPPED].decode("utf8", "ignore")


def _pptx(data: bytes) -> str:
    with zipfile.ZipFile(io.BytesIO(data)) as z:
        def num(name):
            return int(re.search(r"(\d+)\.xml$", name).group(1))
        slides = sorted((n for n in z.namelist() if re.fullmatch(r"ppt/slides/slide\d+\.xml", n)), key=num)[:300]
        notes = {num(n): n for n in z.namelist() if re.fullmatch(r"ppt/notesSlides/notesSlide\d+\.xml", n)}
        out = []
        for name in slides:
            text = _clean(_xml_text(_read(z, name), "a:t", "a:p"))
            note = ""
            if num(name) in notes:  # speaker notes often hold the real explanation
                note = _clean(_xml_text(_read(z, notes[num(name)]), "a:t", "a:p"))
                note = re.sub(r"^\d+$", "", note, flags=re.M).strip()  # the slide number in the notes page
            if text or note:
                out.append(f"[Slide {num(name)}]\n{text}" + (f"\nNotes: {note}" if note else ""))
        return "\n\n".join(out)


def _docx(data: bytes) -> str:
    with zipfile.ZipFile(io.BytesIO(data)) as z:
        return _xml_text(_read(z, "word/document.xml"), "w:t", "w:p")


def _pdf(data: bytes) -> str:
    from pypdf import PdfReader
    reader = PdfReader(io.BytesIO(data))
    return "\n\n".join((p.extract_text() or "") for p in reader.pages[:60])


def read_file(name: str, data: bytes) -> str:
    """Plain text of an uploaded file. Raises ValueError with a message for the teacher."""
    ext = name.lower().rsplit(".", 1)[-1] if "." in name else ""
    if len(data) > MAX_FILE_MB * 1_000_000:
        raise ValueError(f"{name} is bigger than {MAX_FILE_MB} MB.")
    try:
        if ext == "pptx":
            text = _pptx(data)
        elif ext == "docx":
            text = _docx(data)
        elif ext == "pdf":
            text = _pdf(data)
        elif ext in ("txt", "md"):
            text = data.decode("utf8", "ignore")
        elif ext in ("ppt", "doc"):
            raise ValueError(f"{name} is an old Office file. Open it and save it as .{ext}x first.")
        else:
            raise ValueError(f"{name}: this kind of file can't be read. Use PowerPoint, Word, PDF or text.")
    except (zipfile.BadZipFile, KeyError):
        raise ValueError(f"{name} could not be opened. It may be damaged.") from None
    except ValueError:
        raise
    except Exception:  # noqa: BLE001 - any parser error becomes a simple message
        raise ValueError(f"{name} could not be read.") from None
    text = _clean(text)
    if not text:
        raise ValueError(f"No text was found in {name}. (Pictures of text, like scanned pages, can't be read.)")
    return text[:MAX_CHARS_EACH]


# ---------------------------------------------------------------- links
def _public_host(host: str) -> bool:
    """True when every address of the host is on the public internet (not this server or a home network)."""
    try:
        addrs = {a[4][0] for a in socket.getaddrinfo(host, None)}
    except socket.gaierror:
        return False
    return bool(addrs) and all(ipaddress.ip_address(a.split("%")[0]).is_global for a in addrs)


def _google_export(url: str) -> str:
    """Shared Google Docs / Slides links become their plain-text export link."""
    m = re.match(r"https://docs\.google\.com/(document|presentation)/d/([\w-]+)", url)
    if not m:
        return url
    kind, doc_id = m.groups()
    return (f"https://docs.google.com/document/d/{doc_id}/export?format=txt" if kind == "document" else
            f"https://docs.google.com/presentation/d/{doc_id}/export/txt")


def _html_text(html: str) -> tuple[str, str]:
    from bs4 import BeautifulSoup
    soup = BeautifulSoup(html, "html.parser")
    title = soup.title.get_text(" ", strip=True) if soup.title else ""
    for tag in soup(["script", "style", "noscript", "nav", "header", "footer", "aside", "form", "svg"]):
        tag.decompose()
    main = soup.find("article") or soup.find("main") or soup.body or soup
    return title, main.get_text("\n", strip=True)


def read_link(url: str) -> tuple[str, str]:
    """(title, plain text) of a web page or shared Google Doc/Slides. Raises ValueError for the teacher."""
    url = url.strip()
    if not re.match(r"https?://", url):
        url = "https://" + url
    start = url
    url = _google_export(url)
    for _ in range(5):  # follow redirects ourselves, checking each address
        host = urlparse(url).hostname or ""
        if urlparse(url).scheme not in ("http", "https") or not _public_host(host):
            raise ValueError(f"This link can't be opened: {start}")
        try:
            r = requests.get(url, timeout=15, stream=True, allow_redirects=False,
                             headers={"User-Agent": "Mozilla/5.0 (MathLaro lesson reader)"})
        except requests.RequestException:
            raise ValueError(f"This link could not be reached: {start}") from None
        if r.is_redirect:
            url = urljoin(url, r.headers.get("location", ""))
            continue
        break
    else:
        raise ValueError(f"This link redirects too many times: {start}")
    if r.status_code in (401, 403) or "accounts.google.com" in url or \
            (r.status_code == 404 and "docs.google.com" in start):
        raise ValueError(f"This link is private: {start}. Share it as \"Anyone with the link\" and try again.")
    if r.status_code >= 400:
        raise ValueError(f"This link did not open (error {r.status_code}): {start}")
    data = r.raw.read(MAX_DOWNLOAD + 1, decode_content=True)
    kind = r.headers.get("content-type", "").lower()
    name = urlparse(start).path.rsplit("/", 1)[-1] or start
    if "pdf" in kind or start.lower().endswith(".pdf"):
        return name, read_file(name if name.lower().endswith(".pdf") else "file.pdf", data)
    if "presentationml" in kind or "wordprocessingml" in kind:
        ext = "pptx" if "presentationml" in kind else "docx"
        return name, read_file(f"file.{ext}", data)
    text = data.decode(r.encoding or "utf8", "ignore")
    title = ""
    if "html" in kind or text.lstrip()[:15].lower().startswith(("<!doctype", "<html")):
        title, text = _html_text(text)
    text = _clean(text)
    if len(text) < 40:
        raise ValueError(f"Not enough text was found at {start}. (Videos and pictures can't be read.)")
    return title or start, text[:MAX_CHARS_EACH]


def combine(notes: str, parts: list[tuple[str, str]]) -> str:
    """Teacher's typed notes plus each material, under its own heading, kept within MAX_CHARS_ALL."""
    out = [notes.strip()[:8000]] if notes.strip() else []
    share = (MAX_CHARS_ALL - len(out[0]) if out else MAX_CHARS_ALL) // max(1, len(parts)) - 100
    for label, text in parts:  # each material gets a fair share of the space, fenced off as quoted content
        safe = re.sub(r"</?material", "(material", text[:share], flags=re.I)
        out.append(f'\n<material from="{label.replace(chr(34), chr(39))}">\n{safe}\n</material>')
    return "\n".join(out)[:MAX_CHARS_ALL]
